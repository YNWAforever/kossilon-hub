import { afterEach, expect, it, vi } from "vitest";
import { createTrustRepository } from "./repository";

const { end } = vi.hoisted(() => ({ end: vi.fn() }));
vi.mock("@/server/db/client", () => ({
  getSqlClient: () => Object.assign(() => undefined, { end, begin: vi.fn() }),
}));

afterEach(() => vi.clearAllMocks());

it("never closes the shared connection every other request depends on", async () => {
  const repository = createTrustRepository() as { close?: () => Promise<void> };
  await repository.close?.();
  expect(end).not.toHaveBeenCalled();
});
