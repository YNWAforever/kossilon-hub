import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { PRODUCT_NAME } from "@/lib/brand";
import { createNeonAuthClient } from "./neon-auth-client";
import { getAuthenticatedActor, getNeonAuthClientConfiguration } from "./neon-auth-rpc";
import { isDemoAuthEnabled, magicLinkCallback } from "./route-guard";
import {
  demoUsers,
  getStoredSession,
  isAdmin,
  loginAsDemoUser,
  loginWithCredentials,
  loginWithDemoUser,
  logout,
  type AuthSession,
  type DemoUser,
} from "./session";
import type { AuthenticatedActor, VerifiedAuthUser } from "./types";
import type { QueryClient } from "@tanstack/react-query";
import { ensureActorQueryScope } from "./query-scope";
import { userErrorMessage } from "@/lib/user-error-message";

type AuthActionResult = { ok: true; message?: string } | { ok: false; error: string };
type AuthIssue = { kind: "unauthenticated" | "unauthorized" | "service"; message: string };

// eslint-disable-next-line react-refresh/only-export-components -- Shared by the verified root guard.
export function classifyAuthFailure(error: unknown): AuthIssue {
  const failure = error as { status?: number; statusCode?: number; message?: unknown } | null;
  const status = failure?.status ?? failure?.statusCode;
  const message = typeof failure?.message === "string" ? failure.message : "";
  if (status === 403 || message.startsWith("Forbidden:")) {
    return {
      kind: "unauthorized",
      message: `此帳戶未獲授權使用 ${PRODUCT_NAME}，請聯絡管理員或改用其他帳戶。`,
    };
  }
  if (status === 401 || message.startsWith("Unauthorized:")) {
    return { kind: "unauthenticated", message: "登入連結已過期或會話已失效，請重新登入。" };
  }
  // A provider quota refusal is not transient, and "retry" is the one piece of
  // advice that cannot work: it lasted three days the first time it happened.
  // Neon answers with HTTP 402 and the message below, and the auth proxy passes
  // both through, so the reader is told what actually happened and who can fix it.
  if (status === 402 || /quota/i.test(message)) {
    return {
      kind: "service",
      message: "工作空間已達服務用量上限，暫時未能登入。請聯絡管理員處理。",
    };
  }
  return { kind: "service", message: "登入服務暫時無法使用，請重試。" };
}

// eslint-disable-next-line react-refresh/only-export-components -- Both auth entry points use the same bound.
export async function readAuthWithTimeout<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Auth service timed out.")), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type AuthContextValue = {
  session: AuthSession | null;
  isHydrated: boolean;
  authIssue: AuthIssue | null;
  signOutState: SignOutMarker["state"] | null;
  retrySession: () => Promise<AuthActionResult>;
  demoUsers: readonly DemoUser[];
  isCurrentUserAdmin: boolean;
  login: (email: string, password: string) => Promise<AuthActionResult>;
  loginWithMagicLink: (email: string, redirect?: string | null) => Promise<AuthActionResult>;
  loginWithGoogle: (redirect?: string | null) => Promise<AuthActionResult>;
  loginDemo: (userId: string) => Promise<AuthActionResult>;
  loginDemoUser: (user: DemoUser) => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const NOT_READY = { ok: false, error: "登入服務載入中…" } as const;

type SignOutMarker = {
  state: "pending" | "failed" | "signed-out";
  message?: string;
  completion?: Promise<void>;
};
type AuthLifecycle = {
  marker: SignOutMarker | null;
  current: { current: SignOutMarker | null };
  update: (marker: SignOutMarker | null) => void;
};
const AuthLifecycleContext = createContext<AuthLifecycle | null>(null);

function createAuthLifecycleStore() {
  const current: AuthLifecycle["current"] = { current: null };
  const listeners = new Set<() => void>();
  return {
    current,
    snapshot: () => current.current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update: (marker: SignOutMarker | null) => {
      current.current = marker;
      listeners.forEach((listener) => listener());
    },
  };
}
// Each router/request owns its QueryClient. Its lifecycle survives root error
// presentation and cache clearing without sharing sign-out state with others.
const authLifecycles = new WeakMap<QueryClient, ReturnType<typeof createAuthLifecycleStore>>();

/** Keep explicit sign-out intent for the router/client's whole lifetime. */
export function AuthSessionBoundary({
  children,
  queryClient,
}: {
  children: ReactNode;
  queryClient?: QueryClient;
}) {
  const inherited = useContext(AuthLifecycleContext);
  const [fallback] = useState(createAuthLifecycleStore);
  let store = queryClient ? authLifecycles.get(queryClient) : fallback;
  if (!store) {
    store = createAuthLifecycleStore();
    authLifecycles.set(queryClient!, store);
  }
  const marker = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const lifecycle = useMemo(
    () => ({ marker, current: store.current, update: store.update }),
    [marker, store],
  );
  return (
    <AuthLifecycleContext.Provider value={inherited ?? lifecycle}>
      {children}
    </AuthLifecycleContext.Provider>
  );
}

export function AuthProvider({
  children,
  queryClient,
}: {
  children: ReactNode;
  queryClient?: QueryClient;
}) {
  if (isDemoAuthEnabled()) {
    return <DemoAuthProvider>{children}</DemoAuthProvider>;
  }

  return (
    <AuthSessionBoundary queryClient={queryClient}>
      <NeonAuthBootstrap queryClient={queryClient}>{children}</NeonAuthBootstrap>
    </AuthSessionBoundary>
  );
}

function NeonAuthBootstrap({
  children,
  queryClient,
}: {
  children: ReactNode;
  queryClient?: QueryClient;
}) {
  const lifecycle = useContext(AuthLifecycleContext);
  const [url, setUrl] = useState<string | null>(null);
  const [configurationError, setConfigurationError] = useState<string | null>(null);

  const configurationVersion = useRef(0);
  const retrySession = useCallback(async (): Promise<AuthActionResult> => {
    const version = ++configurationVersion.current;
    setConfigurationError(null);
    try {
      const configuration = await readAuthWithTimeout(() => getNeonAuthClientConfiguration());
      if (version === configurationVersion.current) setUrl(configuration.url);
      return { ok: true };
    } catch {
      const message = classifyAuthFailure(null).message;
      if (version === configurationVersion.current) setConfigurationError(message);
      return { ok: false, error: message };
    }
  }, []);
  useEffect(() => {
    void retrySession();
    return () => {
      // Invalidate every pending attempt, including retries started after mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      configurationVersion.current++;
    };
  }, [retrySession]);

  const unavailable = useCallback(
    async (): Promise<AuthActionResult> => ({
      ok: false,
      error: configurationError ?? NOT_READY.error,
    }),
    [configurationError],
  );
  const value = useMemo<AuthContextValue>(
    () => ({
      session: null,
      isHydrated: configurationError !== null,
      authIssue: configurationError ? { kind: "service", message: configurationError } : null,
      signOutState: lifecycle?.marker?.state ?? null,
      retrySession,
      demoUsers: [],
      isCurrentUserAdmin: false,
      login: unavailable,
      loginWithMagicLink: unavailable,
      loginWithGoogle: unavailable,
      loginDemo: unavailable,
      loginDemoUser: unavailable,
      signOut: async () => {
        throw new Error(configurationError ?? NOT_READY.error);
      },
    }),
    [configurationError, lifecycle?.marker?.state, retrySession, unavailable],
  );

  // One provider element from first paint onwards. Swapping element types when
  // the URL arrived rebuilt everything inside, which emptied a login form that
  // someone (or their password manager) had already filled in.
  return (
    <NeonAuthProvider url={url} bootstrap={value} queryClient={queryClient}>
      {children}
    </NeonAuthProvider>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function toAuthSession(actor: AuthenticatedActor, user: VerifiedAuthUser): AuthSession {
  const name = user.name?.trim() || user.email;
  return {
    id: actor.userId ?? actor.authUserId,
    name,
    email: user.email,
    role: actor.role,
    initials: initials(name),
    team: actor.teamId ?? (actor.role === "Client" ? "客戶入口" : "未分配"),
    signedInAt: new Date().toISOString(),
  };
}

function NeonAuthProvider({
  children,
  url,
  bootstrap,
  queryClient,
}: {
  children: ReactNode;
  /** Null until the sign-in service's configuration has loaded. */
  url: string | null;
  /** What `useAuth` answers until then. */
  bootstrap: AuthContextValue;
  queryClient?: QueryClient;
}) {
  const client = useMemo(() => (url ? createNeonAuthClient(url) : null), [url]);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const [authIssue, setAuthIssue] = useState<AuthIssue | null>(null);
  const sessionVersion = useRef(0);
  const {
    marker,
    current: signOutMarker,
    update: updateSignOut,
  } = useContext(AuthLifecycleContext)!;
  const publishSignOut = useCallback((attempt: SignOutMarker) => {
    setSession(null);
    setIsHydrated(attempt.state !== "pending");
    setAuthIssue(
      attempt.state === "failed" ? { kind: "service", message: attempt.message! } : null,
    );
  }, []);

  const refreshSession = useCallback(async (): Promise<AuthActionResult> => {
    if (!client) return NOT_READY;
    const version = ++sessionVersion.current;
    if (signOutMarker.current) {
      publishSignOut(signOutMarker.current);
      return {
        ok: false,
        error:
          signOutMarker.current.message ??
          (signOutMarker.current.state === "signed-out"
            ? "已登出，請重新登入。"
            : "正在登出，請稍候。"),
      };
    }
    setIsHydrated(false);
    setAuthIssue(null);
    try {
      const verified = await readAuthWithTimeout(async () => {
        const result = await client.getSession();
        if (result.error) throw result.error;
        if (!result.data?.user) return null;
        const actor = await getAuthenticatedActor();
        if (!actor.active) throw new Error("Forbidden: account is inactive.");
        if (actor.authUserId !== result.data.user.id)
          throw new Error("Auth session identity mismatch.");
        return { actor, user: result.data.user };
      });
      if (version !== sessionVersion.current)
        return { ok: false, error: "登入狀態已更新，請重試。" };
      if (queryClient) await ensureActorQueryScope(queryClient, verified?.actor ?? null);
      if (version !== sessionVersion.current)
        return { ok: false, error: "登入狀態已更新，請重試。" };
      setSession(verified ? toAuthSession(verified.actor, verified.user) : null);
      if (!verified) return { ok: false, error: classifyAuthFailure({ status: 401 }).message };
      return { ok: true };
    } catch (error) {
      const issue = classifyAuthFailure(error);
      if (version === sessionVersion.current) {
        if (queryClient && issue.kind !== "service") await ensureActorQueryScope(queryClient, null);
        if (version === sessionVersion.current) {
          setSession(null);
          setAuthIssue(issue);
        }
      }
      return { ok: false, error: issue.message };
    } finally {
      if (version === sessionVersion.current) setIsHydrated(true);
    }
  }, [client, publishSignOut, queryClient, signOutMarker]);

  useEffect(() => {
    if (!marker) return;
    sessionVersion.current++;
    publishSignOut(marker);
  }, [marker, publishSignOut]);

  useEffect(() => {
    if (!client) return;
    void refreshSession();
    return () => {
      // Invalidate every pending attempt, including retries started after mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      sessionVersion.current++;
    };
  }, [client, refreshSession]);

  const login = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      if (!client) return NOT_READY;
      if (signOutMarker.current && signOutMarker.current.state !== "signed-out")
        return { ok: false, error: "登出尚未確認，請先重試登出。" };
      const version = sessionVersion.current;
      const result = await client.signIn.email({ email, password });
      if (version !== sessionVersion.current)
        return { ok: false, error: "登入狀態已更新，請重試。" };
      if (result.error) {
        // better-auth's messages are English ("Invalid email or password").
        return {
          ok: false,
          error:
            result.error.status === 401
              ? "電郵或密碼不正確。"
              : userErrorMessage(result.error, "登入失敗，請稍後再試。"),
        };
      }

      // Only a new, explicit successful sign-in may clear confirmed sign-out.
      if (signOutMarker.current?.state === "signed-out") updateSignOut(null);
      return refreshSession();
    },
    [client, refreshSession, signOutMarker, updateSignOut],
  );
  const loginWithMagicLink = useCallback(
    async (email: string, redirect?: string | null): Promise<AuthActionResult> => {
      if (!client) return NOT_READY;
      if (signOutMarker.current && signOutMarker.current.state !== "signed-out")
        return { ok: false, error: "登出尚未確認，請先重試登出。" };
      const normalizedEmail = email.trim().toLowerCase();
      const result = await client.signIn.magicLink({
        email: normalizedEmail,
        callbackURL: magicLinkCallback(window.location.origin, redirect),
        newUserCallbackURL: magicLinkCallback(window.location.origin, redirect),
      });

      if (result.error) {
        return { ok: false, error: userErrorMessage(result.error, "未能傳送登入連結。") };
      }

      return { ok: true, message: "請查看電郵中的登入連結。" };
    },
    [client, signOutMarker],
  );
  const loginWithGoogle = useCallback(
    async (redirect?: string | null): Promise<AuthActionResult> => {
      if (!client) return NOT_READY;
      if (signOutMarker.current && signOutMarker.current.state !== "signed-out")
        return { ok: false, error: "登出尚未確認，請先重試登出。" };
      const result = await client.signIn.social({
        provider: "google",
        callbackURL: magicLinkCallback(window.location.origin, redirect),
        newUserCallbackURL: magicLinkCallback(window.location.origin, redirect),
      });

      if (result.error) {
        return { ok: false, error: userErrorMessage(result.error, "未能完成 Google 登入。") };
      }

      // better-auth's default redirectPlugin has already started navigating the
      // browser to Google at this point (see client/config.mjs — active whenever
      // the response carries {url, redirect: true}, which signIn.social's success
      // response always does). There is nothing further to do here.
      return { ok: true };
    },
    [client, signOutMarker],
  );
  const demoUnavailable = useCallback(
    async (): Promise<AuthActionResult> => ({
      ok: false,
      error: "示範登入已停用。",
    }),
    [],
  );
  const signOut = useCallback(async () => {
    if (!client) throw new Error(NOT_READY.error);
    if (signOutMarker.current?.state === "pending") return signOutMarker.current.completion;
    sessionVersion.current++;
    const attempt: SignOutMarker = { state: "pending" };
    updateSignOut(attempt);
    publishSignOut(attempt);
    attempt.completion = (async () => {
      try {
        if (queryClient) await ensureActorQueryScope(queryClient, null);
        const result = await readAuthWithTimeout(() => client.signOut());
        if (result.error) throw result.error;
        updateSignOut({ state: "signed-out" });
      } catch {
        const message = "未能確認登出，請重試登出；暫不恢復帳戶內容。";
        updateSignOut({ state: "failed", message });
        throw new Error(message);
      }
    })();
    return attempt.completion;
  }, [client, publishSignOut, queryClient, signOutMarker, updateSignOut]);
  const retrySession = useCallback(async (): Promise<AuthActionResult> => {
    if (signOutMarker.current?.state === "failed") {
      try {
        await signOut();
      } catch {
        return { ok: false, error: signOutMarker.current?.message ?? "未能確認登出。" };
      }
    }
    return refreshSession();
  }, [refreshSession, signOut, signOutMarker]);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      isHydrated,
      authIssue,
      signOutState: marker?.state ?? null,
      retrySession,
      demoUsers: [],
      isCurrentUserAdmin: isAdmin(session),
      login,
      loginWithMagicLink,
      loginWithGoogle,
      loginDemo: demoUnavailable,
      loginDemoUser: demoUnavailable,
      signOut,
    }),
    [
      authIssue,
      demoUnavailable,
      isHydrated,
      login,
      loginWithGoogle,
      loginWithMagicLink,
      marker?.state,
      retrySession,
      session,
      signOut,
    ],
  );

  return <AuthContext.Provider value={client ? value : bootstrap}>{children}</AuthContext.Provider>;
}

function DemoAuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  // Storage is only readable after mount. Until then the session is unknown, not
  // absent — reporting hydrated early sent every refresh/deep link to /login.
  const [isHydrated, setIsHydrated] = useState(false);

  useEffect(() => {
    setSession(getStoredSession());
    setIsHydrated(true);
  }, []);

  const wrapResult = useCallback((result: ReturnType<typeof loginWithCredentials>) => {
    if (result.ok) setSession(result.session);
    return Promise.resolve<AuthActionResult>(result.ok ? { ok: true } : result);
  }, []);
  const login = useCallback(
    (email: string, password: string) => wrapResult(loginWithCredentials(email, password)),
    [wrapResult],
  );
  const loginDemo = useCallback(
    (userId: string) => wrapResult(loginAsDemoUser(userId)),
    [wrapResult],
  );
  const loginDemoUser = useCallback(
    (user: DemoUser) => wrapResult(loginWithDemoUser(user)),
    [wrapResult],
  );
  const magicLinkUnavailable = useCallback(
    async (): Promise<AuthActionResult> => ({
      ok: false,
      error: "示範登入已停用。",
    }),
    [],
  );
  const signOut = useCallback(async () => {
    logout();
    setSession(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      isHydrated,
      authIssue: null,
      signOutState: null,
      retrySession: async () => ({ ok: true }),
      demoUsers,
      isCurrentUserAdmin: isAdmin(session),
      login,
      loginWithMagicLink: magicLinkUnavailable,
      loginWithGoogle: magicLinkUnavailable,
      loginDemo,
      loginDemoUser,
      signOut,
    }),
    [isHydrated, login, loginDemo, loginDemoUser, magicLinkUnavailable, session, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- Provider and hook share this feature module.
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider.");
  return value;
}
