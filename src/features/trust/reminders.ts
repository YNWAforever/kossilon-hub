/**
 * The scheduled customer reminders a company can explicitly pause.
 *
 * Keep this list aligned with 0087's cancel_unstarted_company_reminders. Staff
 * alerts, manual correspondence and other operational notices are deliberately
 * outside a company automation kill switch.
 */
export const COMPANY_REMINDER_NOTIFICATION_TYPES = [
  "annual_return_reminder_1_month",
  "annual_return_reminder_2_week",
  "annual_return_reminder_1_week",
  "service_subscription_reminder_1_month",
  "service_subscription_reminder_2_week",
  "service_subscription_reminder_1_week",
] as const;

export type ReminderSafetySnapshot = {
  /** Companies whose automation is currently enabled, regardless of channel config. */
  activeCompanies: number;
  /** Scheduled customer reminders waiting or retrying, not yet handed to a transport. */
  queuedUnstartedReminders: number;
  /** Rows that may already have reached a provider and cannot be recalled by a pause. */
  inFlightReminders: number;
  /** Rows that the existing 0087 pause rule cancelled in the current database. */
  cancelledByPause: number;
};

export type PauseAllCompanyRemindersResult = {
  pausedCompanies: number;
  cancelledQueuedReminders: number;
  inFlightRemindersNotCancelled: number;
};
