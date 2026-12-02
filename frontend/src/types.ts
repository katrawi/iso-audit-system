export type Role = 'admin' | 'unit';

export interface Me {
  name: string;
  role: Role;
  must_change_password?: boolean;
}

export interface AuditCycleRow {
  id: number;
  code: string;
  academic_year: string;
  cycle_no: number;
  name: string;
  start_date: string;
  end_date: string;
  status: 'مخططة' | 'نشطة' | 'مغلقة' | string;
  is_current: boolean;
  notes: string;
  submissions_count?: number;
  created_at?: string;
}

export interface CyclesResp {
  current_cycle_id: number;
  cycles: AuditCycleRow[];
}

export interface StandardRow {
  id: number;
  code: string;
  title: string;
  section: string;
  questions: string[];
  evidence: string;
  approval: boolean;
  status: string | null;
  engine_status: string | null;
  learned: boolean | null;
  learned_count?: number | null;
  learned_strictness?: number | null;
  score: number | null;
  reasons: string[] | null;
  last_file: string | null;
  last_at: string | null;
  feedbacks: {
    from: string;
    message: string;
    at: string;
    correction?: string | null;
  }[];
  submissions?: {
    id: number;
    file: string;
    cycle_id?: number;
    cycle_code?: string;
    status: string;
    engine_status: string | null;
    score: number;
    reasons: string[];
    at: string;
  }[];
  learnedInfo?: { count: number; strictness?: number } | { count?: null } | null;
}

export interface MyStandardsResp {
  unit: string;
  cycle?: AuditCycleRow;
  progress: number;
  standards: StandardRow[];
  summary?: {
    docs_count: number;
    open_capas: number;
    findings: {
      id: number;
      clause: string;
      finding_type: string;
      description: string;
      status: string;
      due_date: string;
    }[];
    capas: {
      id: number;
      ref: string;
      clause: string;
      nc_type: string;
      problem: string;
      status: string;
      due_date: string;
    }[];
  };
}

export interface AdminStandard {
  id: number;
  code: string;
  title: string;
  section: string;
  evidence: string;
  keywords: string[];
  questions?: string[];
  approval: boolean;
  units_count?: number;
}

export interface UnitRow {
  id: number;
  name: string;
  username: string;
  section?: string;
  standards: number;
  progress: number;
  counts: Record<string, number>;
}

export interface UserRow {
  id: number;
  name: string;
  username: string;
  password?: string;
  has_password?: boolean;
  is_active?: boolean;
  must_change_password?: boolean;
  last_login_at?: string;
  section: string;
  role: 'admin' | 'unit';
  standards_count: number;
  progress: number;
  created_at: string;
}

export interface Submission {
  id: number;
  file: string;
  cycle_id?: number;
  cycle_code?: string;
  status: string;
  engine_status: string | null;
  engine_score?: number | null;
  engine?: string;
  score: number;
  reasons: string[];
  at: string;
  deleted?: boolean;
  delete_reason?: string;
  feedbacks: {
    from: string;
    message: string;
    correction?: string | null;
  }[];
}

export interface UnitDetail {
  unit: { id: number; name: string; section?: string };
  cycle?: AuditCycleRow;
  progress: number;
  standards: (StandardRow & {
    keywords?: string[];
    engine_score?: number | null;
    history: Submission[];
  })[];
}

export interface ControlledDocVersion {
  id: number;
  version: string;
  filename: string;
  download_url: string;
  created_at: string;
  uploaded_by: string;
}

export interface ControlledDoc {
  id: number;
  code: string;
  title: string;
  doc_type: string;
  owner: string;
  unit_id?: number | null;
  version: string;
  status: string;
  approved_by: string;
  approved_at: string;
  next_review: string;
  review_due?: boolean;
  notes: string;
  filename: string;
  download_url: string;
  updated_at: string;
  versions?: ControlledDocVersion[];
}

export interface AuditFinding {
  id: number;
  audit_id: number;
  clause: string;
  unit_name: string;
  unit_id?: number | null;
  finding_type: 'مطابقة' | 'OFI' | 'NC بسيطة' | 'NC رئيسية' | string;
  description: string;
  evidence: string;
  owner: string;
  due_date: string;
  status: string;
  capa_id?: number | null;
}

export interface AuditProgram {
  id: number;
  ref: string;
  audit_type: 'داخلي' | 'خارجي' | string;
  scope: string;
  standard_ref: string;
  auditee: string;
  auditee_unit_ids?: number[];
  auditors: string;
  planned_date: string;
  status: string;
  summary: string;
  report_file: string;
  report_url: string;
  created_at: string;
  findings_count: number;
  nc_count: number;
  findings?: AuditFinding[];
}

export interface CapaRecord {
  id: number;
  ref: string;
  source: string;
  unit_name: string;
  unit_id?: number | null;
  clause: string;
  nc_type: string;
  problem: string;
  containment: string;
  root_cause: string;
  corrective_action: string;
  owner: string;
  due_date: string;
  overdue?: boolean;
  status: string;
  evidence: string;
  effectiveness: string;
  verified_by?: string;
  verified_at?: string;
  closed_by?: string;
  closed_at: string;
  created_at: string;
  updated_at: string;
}

export interface AuditLogRow {
  id: number;
  at: string;
  actor_id: number | null;
  actor_name: string;
  action: string;
  entity: string;
  entity_id: string;
  detail: string;
  ip: string;
}
