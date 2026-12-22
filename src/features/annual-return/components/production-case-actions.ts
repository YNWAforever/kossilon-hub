import {
  addAnnualReturnCaseNote,
  assignAnnualReturnCaseOwner,
  queueAnnualReturnWhatsAppReminderMessage,
  updateAnnualReturnChecklistItem,
  updateAnnualReturnFilingProof,
  updateAnnualReturnPayment,
  stepBackAnnualReturnCase,
  updateAnnualReturnStatus,
} from "../server-fns";
import type { AnnualReturnStatus, ChecklistStatus, PaymentStatus } from "../types";

export type ProductionCaseCommandAdapters = {
  assignOwner: typeof assignAnnualReturnCaseOwner;
  updateStatus: typeof updateAnnualReturnStatus;
  stepBack: typeof stepBackAnnualReturnCase;
  updateChecklist: typeof updateAnnualReturnChecklistItem;
  updatePayment: typeof updateAnnualReturnPayment;
  addNote: typeof addAnnualReturnCaseNote;
  sendReminder: typeof queueAnnualReturnWhatsAppReminderMessage;
  updateFilingProof: typeof updateAnnualReturnFilingProof;
};

const defaultProductionCaseCommands: ProductionCaseCommandAdapters = {
  assignOwner: assignAnnualReturnCaseOwner,
  updateStatus: updateAnnualReturnStatus,
  stepBack: stepBackAnnualReturnCase,
  updateChecklist: updateAnnualReturnChecklistItem,
  updatePayment: updateAnnualReturnPayment,
  addNote: addAnnualReturnCaseNote,
  sendReminder: queueAnnualReturnWhatsAppReminderMessage,
  updateFilingProof: updateAnnualReturnFilingProof,
};

export function createProductionCaseActions(
  caseId: string,
  commands: ProductionCaseCommandAdapters = defaultProductionCaseCommands,
  readVersion?: () => string | null | undefined,
) {
  const version = () => {
    const expectedVersion = readVersion?.();
    return expectedVersion ? { expectedVersion } : {};
  };
  return {
    assignOwner: (ownerId: string) => commands.assignOwner({ data: { caseId, ownerId } }),
    updateStatus: (nextStatus: AnnualReturnStatus) =>
      commands.updateStatus({ data: { caseId, nextStatus, ...version() } }),
    stepBack: (input: { expectedStatus: AnnualReturnStatus; reason: string }) =>
      commands.stepBack({ data: { caseId, ...input } }),
    updateChecklist: (input: {
      itemId: string;
      status: ChecklistStatus;
      documentId: string | null;
    }) => commands.updateChecklist({ data: { caseId, ...input } }),
    updatePayment: (input: { status: PaymentStatus; paymentProofDocumentId: string | null }) =>
      commands.updatePayment({ data: { caseId, ...input } }),
    addNote: (body: string) => commands.addNote({ data: { caseId, body } }),
    sendReminder: (input: { recipientName: string; recipientPhone: string; commandUuid: string }) =>
      commands.sendReminder({ data: { caseId, ...input } }),
    submitPacket: () =>
      commands.updateStatus({ data: { caseId, nextStatus: "NAR1 prepared", ...version() } }),
    acceptReceipt: (input: { filingReference: string; confirmationDocumentId: string }) =>
      commands.updateFilingProof({ data: { caseId, ...input } }),
  };
}
