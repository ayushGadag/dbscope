import { requestJson } from './api';
import type {
  DatabaseConfig,
  RiskAssessment,
  SchemaMetadata,
  UnifiedAnalysisResult,
} from '../types';

interface TestConnectionResult {
  success: boolean;
  message: string;
  details: string;
}

interface ScanDatabaseResult {
  success: boolean;
  tablesCount: number;
  columnsCount: number;
  message: string;
  schemaData?: SchemaMetadata;
}

interface ZipUploadResult {
  success: boolean;
  filename: string;
  size: string;
  status: string;
  message?: string;
}

interface GitHubScanResult {
  success: boolean;
  repoName: string;
  branch: string;
  status: string;
  message?: string;
}

export interface ActiveTelemetrySnapshot {
  sql: string;
  changedObject: string;
  unified?: UnifiedAnalysisResult;
  risk?: RiskAssessment;
  updatedAt?: string;
}

const DEFAULT_DB_CONFIG: DatabaseConfig = {
  type: 'PostgreSQL',
  host: '',
  port: 5432,
  database: '',
  username: '',
  password: '',
};

let _sessionDbConfig: DatabaseConfig = { ...DEFAULT_DB_CONFIG };

const DB_CONFIG_KEY = 'dbscope_active_db_config';
const SOURCE_KEY = 'dbscope_active_source';
const ANALYSIS_TARGET_KEY = 'dbscope_active_analysis_target';
const SCHEMA_METADATA_KEY = 'dbscope_active_schema_metadata';
const TELEMETRY_KEY = 'dbscope_active_telemetry';

export const DBSCOPE_STATE_EVENT = 'dbscope:state-changed';

function emitStateChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DBSCOPE_STATE_EVENT));
  }
}

export interface ActiveAnalysisTarget {
  sql?: string;
  changedObject: string;
}

const DEFAULT_ANALYSIS_TARGET: ActiveAnalysisTarget = {
  sql: 'ALTER TABLE users DROP COLUMN email;',
  changedObject: 'users.email',
};

let _sessionAnalysisTarget: ActiveAnalysisTarget = { ...DEFAULT_ANALYSIS_TARGET };

export const scannerService = {
  /**
   * Get cached PostgreSQL schema metadata inspected in this session.
   */
  getActiveSchemaMetadata(): SchemaMetadata | null {
    try {
      const stored = sessionStorage.getItem(SCHEMA_METADATA_KEY);
      if (stored) {
        return JSON.parse(stored) as SchemaMetadata;
      }
    } catch {
      // sessionStorage unavailable
    }
    return null;
  },

  /**
   * Persist inspected PostgreSQL schema metadata for this session.
   */
  saveActiveSchemaMetadata(metadata: SchemaMetadata | null): void {
    try {
      if (metadata) {
        sessionStorage.setItem(SCHEMA_METADATA_KEY, JSON.stringify(metadata));
      } else {
        sessionStorage.removeItem(SCHEMA_METADATA_KEY);
      }
    } catch {
      // sessionStorage unavailable
    }
    emitStateChanged();
  },

  /**
   * Get cached analysis & risk telemetry for the current session.
   */
  getActiveTelemetry(): ActiveTelemetrySnapshot | null {
    try {
      const stored = sessionStorage.getItem(TELEMETRY_KEY);
      if (stored) {
        return JSON.parse(stored) as ActiveTelemetrySnapshot;
      }
    } catch {
      // sessionStorage unavailable
    }
    return null;
  },

  /**
   * Save active analysis & risk telemetry for cross-page display.
   */
  saveActiveTelemetry(snapshot: ActiveTelemetrySnapshot | null): void {
    try {
      if (snapshot) {
        sessionStorage.setItem(TELEMETRY_KEY, JSON.stringify(snapshot));
      } else {
        sessionStorage.removeItem(TELEMETRY_KEY);
      }
    } catch {
      // sessionStorage unavailable
    }
    emitStateChanged();
  },

  /**
   * Get the active migration SQL and changed database object for cross-page analysis.
   */
  getActiveAnalysisTarget(): ActiveAnalysisTarget {
    try {
      const stored = sessionStorage.getItem(ANALYSIS_TARGET_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed.changedObject === 'string' && parsed.changedObject.trim()) {
          return {
            sql: typeof parsed.sql === 'string' ? parsed.sql : undefined,
            changedObject: parsed.changedObject,
          };
        }
      }
    } catch {
      // sessionStorage unavailable
    }
    return { ..._sessionAnalysisTarget };
  },

  /**
   * Persist the active migration SQL and changed database object across pages.
   */
  saveActiveAnalysisTarget(target: ActiveAnalysisTarget): void {
    _sessionAnalysisTarget = { ...target };
    try {
      sessionStorage.setItem(ANALYSIS_TARGET_KEY, JSON.stringify(_sessionAnalysisTarget));
    } catch {
      // sessionStorage unavailable
    }
    emitStateChanged();
  },

  /**
   * Get current active database configuration, persisting in session memory.
   * Security: Database passwords are never retrieved from or stored in localStorage.
   */
  getActiveDbConfig(): DatabaseConfig {
    if (_sessionDbConfig.host || _sessionDbConfig.database) {
      return { ..._sessionDbConfig };
    }
    try {
      const stored = localStorage.getItem(DB_CONFIG_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        return {
          type: 'PostgreSQL',
          host: parsed.host || '',
          port: parsed.port || 5432,
          database: parsed.database || '',
          username: parsed.username || '',
          password: _sessionDbConfig.password || '',
        };
      }
    } catch {
      // localStorage unavailable
    }
    return { ...DEFAULT_DB_CONFIG };
  },

  /**
   * Save active database configuration for the current session.
   * Security: The database password is kept strictly in memory for connection requests
   * and is NEVER written to localStorage.
   */
  saveActiveDbConfig(config: DatabaseConfig): void {
    _sessionDbConfig = { ...config };
    try {
      const { password: _, ...safeConfig } = config;
      localStorage.setItem(DB_CONFIG_KEY, JSON.stringify(safeConfig));
    } catch {
      // localStorage unavailable
    }
    emitStateChanged();
  },

  /**
   * Get current active application source archive, persisting between pages.
   */
  getActiveSource(): { name: string; size: string } | null {
    try {
      const stored = localStorage.getItem(SOURCE_KEY);
      if (stored) {
        return JSON.parse(stored);
      }
    } catch {
      // localStorage unavailable
    }
    return null;
  },

  /**
   * Save active application source archive info.
   */
  saveActiveSource(source: { name: string; size: string } | null): void {
    try {
      if (source) {
        localStorage.setItem(SOURCE_KEY, JSON.stringify(source));
      } else {
        localStorage.removeItem(SOURCE_KEY);
      }
    } catch {
      // localStorage unavailable
    }
    emitStateChanged();
  },

  /**
   * Test PostgreSQL connection in strict read-only mode.
   * Calls backend POST /api/metadata/test-connection.
   */
  async testDatabaseConnection(config: DatabaseConfig): Promise<TestConnectionResult> {
    this.saveActiveDbConfig(config);
    if (!config.host || !config.database) {
      return {
        success: false,
        message: 'Connection failed',
        details: 'Database host and database name are required.',
      };
    }

    const payload = {
      host: config.host,
      port: config.port,
      database: config.database,
      username: config.username,
      password: config.password && !config.password.startsWith('•') ? config.password : undefined,
      schema_name: 'public',
    };

    const res = await requestJson<{
      success: boolean;
      message: string;
      details: string;
      database?: string;
      server_version?: string;
    }>('/api/metadata/test-connection', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res.ok && res.data) {
      return {
        success: res.data.success,
        message: res.data.message,
        details: res.data.details,
      };
    }

    if (res.isBackendOffline) {
      return {
        success: false,
        message: 'Backend unavailable',
        details: 'Unable to reach DBScope backend server. Ensure FastAPI is running on port 8000.',
      };
    }

    return {
      success: false,
      message: 'Connection failed',
      details: res.error || 'Failed to connect to PostgreSQL database.',
    };
  },

  /**
   * Inspect PostgreSQL catalog schema metadata without querying business rows.
   * Calls backend POST /api/metadata/inspect.
   */
  async scanDatabaseSchema(config: DatabaseConfig): Promise<ScanDatabaseResult> {
    this.saveActiveDbConfig(config);
    if (!config.host || !config.database) {
      return {
        success: false,
        tablesCount: 0,
        columnsCount: 0,
        message: 'Database host and database name are required for catalog inspection.',
      };
    }

    const payload = {
      host: config.host,
      port: config.port,
      database: config.database,
      username: config.username,
      password: config.password && !config.password.startsWith('•') ? config.password : undefined,
      schema_name: 'public',
    };

    const res = await requestJson<SchemaMetadata>('/api/metadata/inspect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res.ok && res.data) {
      const tablesCount = res.data.total_tables ?? res.data.tables.length;
      const columnsCount =
        res.data.total_columns ??
        res.data.tables.reduce((acc, tbl) => acc + (tbl.columns?.length || 0), 0);

      this.saveActiveSchemaMetadata(res.data);

      return {
        success: true,
        tablesCount,
        columnsCount,
        schemaData: res.data,
        message: `Inspected PostgreSQL schema '${res.data.schema_name}' for ${config.database}. ${tablesCount} tables, ${columnsCount} columns detected.`,
      };
    }

    if (res.isBackendOffline) {
      return {
        success: false,
        tablesCount: 0,
        columnsCount: 0,
        message: 'Unable to reach DBScope backend server. Ensure FastAPI is running on port 8000.',
      };
    }

    return {
      success: false,
      tablesCount: 0,
      columnsCount: 0,
      message: res.error || 'Failed to inspect PostgreSQL schema catalog.',
    };
  },

  /**
   * Upload and safely unpack application source ZIP archive for static AST analysis.
   */
  async validateRepositoryZip(file: File): Promise<ZipUploadResult> {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(2);

    const formData = new FormData();
    formData.append('file', file);

    const res = await requestJson<{
      success: boolean;
      filename: string;
      size: string;
      files_count: number;
      status: string;
      message: string;
    }>('/api/source/upload-zip', {
      method: 'POST',
      body: formData,
    });

    if (res.ok && res.data) {
      this.saveActiveSource({ name: res.data.filename, size: res.data.size });
      return {
        success: true,
        filename: res.data.filename,
        size: res.data.size,
        status: `${res.data.status} (${res.data.files_count} Python files)`,
        message: res.data.message,
      };
    }

    if (res.isBackendOffline) {
      return {
        success: false,
        filename: file.name,
        size: `${sizeMb} MB`,
        status: 'Backend Offline',
        message: 'Unable to reach DBScope backend server to upload and stage ZIP archive.',
      };
    }

    return {
      success: false,
      filename: file.name,
      size: `${sizeMb} MB`,
      status: 'Upload Failed',
      message: res.error || 'Failed to upload and validate ZIP archive.',
    };
  },

  /**
   * Link and scan a public GitHub repository URL for application source code.
   */
  async validateGitHubUrl(url: string): Promise<GitHubScanResult> {
    const trimmed = url.trim();

    const res = await requestJson<{
      success: boolean;
      repo_name: string;
      branch: string;
      url: string;
      files_count: number;
      status: string;
      message: string;
    }>('/api/source/github', {
      method: 'POST',
      body: JSON.stringify({ url: trimmed }),
    });

    if (res.ok && res.data) {
      this.saveActiveSource({ name: res.data.repo_name, size: `${res.data.files_count} Python files` });
      return {
        success: true,
        repoName: res.data.repo_name,
        branch: res.data.branch,
        status: res.data.status,
        message: res.data.message,
      };
    }

    if (res.isBackendOffline) {
      return {
        success: false,
        repoName: '',
        branch: '',
        status: 'Backend Offline',
        message: 'Unable to reach DBScope backend server to scan GitHub repository.',
      };
    }

    return {
      success: false,
      repoName: '',
      branch: '',
      status: 'Connection Failed',
      message: res.error || 'Failed to connect to GitHub repository.',
    };
  },
};
