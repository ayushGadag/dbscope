/**
 * Core domain types for DBScope Enterprise Database Change Impact Analysis Platform.
 * Matches future FastAPI contracts and keeps mock/service layer decoupled.
 */

export interface Project {
  id: string;
  name: string;
  description: string;
  database: 'PostgreSQL';
  framework: 'FastAPI';
  orm: 'SQLAlchemy';
  lastScanned?: string;
  activeMigrationCount: number;
  status: 'active' | 'configured' | 'pending';
}

export interface DatabaseConfig {
  type: 'PostgreSQL';
  host: string;
  port: number;
  database: string;
  username: string;
  password?: string;
  ssl?: boolean;
}

export interface Migration {
  id: string;
  title: string;
  sql: string;
  description?: string;
  createdAt: string;
}

export interface MigrationAnalysis {
  operation: 'DROP_COLUMN' | 'ADD_COLUMN' | 'ALTER_COLUMN' | 'RENAME_COLUMN' | null;
  table?: string;
  column?: string;
  data_type?: string;
  clause?: string;
  new_type?: string;
  old_column?: string;
  new_column?: string;
  changed_object?: string;
  status: 'Detected' | 'Unsupported' | 'Invalid';
  message?: string;
}

export type DependencyNodeType =
  | 'database'
  | 'table'
  | 'column'
  | 'orm_model'
  | 'pydantic_schema'
  | 'fastapi_route';

export interface DependencyNode {
  id: string;
  label: string;
  type: DependencyNodeType;
  category?: string;
  source?: string;
  relationship?: string;
  accentColor?: string;
  file?: string;
  line?: number;
  description?: string;
  blastRadius?: 'High' | 'Medium' | 'Low' | 'Root';
  x?: number;
  y?: number;
}

export interface DependencyEdge {
  id: string;
  source: string;
  target: string;
  relationship: string;
}

export interface DependencyGraphData {
  changed_object: string;
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  summary?: {
    total_nodes: number;
    total_edges: number;
  };
}

export interface DependencyItem {
  name: string;
  type: 'orm_model' | 'pydantic_schema' | 'fastapi_route';
  file: string;
  line: number;
  relationship?: string;
  description?: string;
}

export interface UnifiedAnalysisResult {
  migration: MigrationAnalysis;
  database_verification: {
    is_live_db: boolean;
    table: string;
    table_exists: boolean;
    column: string;
    column_exists: boolean;
    data_type?: string;
    status: string;
    message: string;
  };
  application_dependencies: DependencyItem[];
  potential_impact: {
    severity: 'High' | 'Medium' | 'Low';
    summary: string;
    affected_count: number;
    updates: {
      orm_model: string;
      pydantic_schema: string;
      fastapi_route: string;
    };
  };
  graph: DependencyGraphData;
  is_live_db: boolean;
}

export interface ImpactComponent {
  component: string;
  type: 'orm_model' | 'pydantic_schema' | 'fastapi_route';
  file: string;
  line: number;
  relationship: string;
  severity: 'High' | 'Medium' | 'Low';
}

export interface ImpactResult {
  changed_object: string;
  affectedCount: number;
  components: ImpactComponent[];
  operation?: string;
  explanation?: string;
  impactCategories?: string[];
  affectedTables?: string[];
  affectedColumns?: string[];
}

export interface RiskEvidence {
  title: string;
  detail: string;
  category: string;
}

export interface RiskAssessment {
  changed_object: string;
  riskLevel: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  /** Canonical DBScope risk score on the 0.0–10.0 scale (e.g. 8.0) */
  score: number;
  factors: string[];
  evidence: RiskEvidence[];
  recommendation: string;
  impactScore?: number;
  likelihoodScore?: number;
  /** Canonical DBScope risk score on the 0.0–10.0 scale (e.g. 8.0) */
  rawScore?: number;
  reasons?: string[];
  action?: string;
  affectedLayers?: string[];
  operation?: string;
  impactFactors?: string[];
  likelihoodFactors?: string[];
  limitations?: string[];
}

export interface PlanStep {
  id: number;
  title: string;
  description: string;
  role: string;
  completed?: boolean;
}

export interface MigrationPlan {
  changed_object: string;
  summary: string;
  steps: PlanStep[];
}

export interface Report {
  id: string;
  projectName: string;
  targetDatabase: string;
  proposedMigration: string;
  timestamp: string;
  dependenciesCount: number;
  riskLevel: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  planStepsCount: number;
  summary: string;
}

export interface SchemaColumnMetadata {
  name: string;
  data_type: string;
  is_nullable: boolean;
  is_primary_key: boolean;
}

export interface SchemaForeignKeyMetadata {
  column: string;
  foreign_table: string;
  foreign_column: string;
  constraint_name?: string | null;
}

export interface SchemaConstraintMetadata {
  name: string;
  type: string;
  column?: string | null;
}

export interface SchemaIndexMetadata {
  name: string;
  table: string;
  definition: string;
}

export interface SchemaTableMetadata {
  name: string;
  columns: SchemaColumnMetadata[];
  foreign_keys: SchemaForeignKeyMetadata[];
  constraints: SchemaConstraintMetadata[];
  indexes: SchemaIndexMetadata[];
}

export interface SchemaMetadata {
  tables: SchemaTableMetadata[];
  schema_name: string;
  schemas: string[];
  total_tables: number;
  total_columns: number;
}
