/** No tenant-verified staff invitation API/management credential is available. */
export const staffInvitationCapability = {
  state: "blocked",
  owner: "Auth 管理員",
  message: "供應商電郵邀請未啟用。受保護的預覽環境可在試行控制中心建立測試邀請碼。",
} as const;
