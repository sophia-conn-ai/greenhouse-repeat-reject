export interface GreenhouseApplication {
  id: number;
  candidate_id: number;
  prospect: boolean;
  applied_at: string; // ISO-8601
  rejected_at: string | null;
  status: "active" | "converted" | "hired" | "rejected";
  jobs: Array<{
    id: number;
    name: string;
  }>;
  current_stage: {
    id: number;
    name: string;
  } | null;
  rejection_reason: {
    id: number;
    name: string;
    type: { id: number; name: string };
  } | null;
}

export interface GreenhouseRejectionReason {
  id: number;
  name: string;
  type: {
    id: number;
    name: string;
  };
}

export interface RejectApplicationBody {
  rejection_reason?: {
    id: number;
  };
  notes?: string;
}

export type ProcessResult =
  | { status: "skipped_no_job" }
  | { status: "skipped_no_prior" }
  | { status: "rejected"; priorApplicationId: number; jobId: number }
  | { status: "error"; error: string };

export interface AppConfig {
  apiKey: string;
  onBehalfOfUserId: number;
  rejectionReasonId: number | null;
  sinceDate: Date;
  jobId: number | null;
}
