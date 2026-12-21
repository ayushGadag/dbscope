import { requestJson } from './api';
import { mockMigrations } from '../mock/migrations';
import type { DatabaseConfig, Migration, MigrationAnalysis, UnifiedAnalysisResult } from '../types';

export const migrationService = {
  async getMigrations(): Promise<Migration[]> {
    await new Promise((r) => setTimeout(r, 150));
    return [...mockMigrations];
  },

  /**
   * Analyze SQL migration statement via backend POST /api/migrations/analyze.
   */
  async analyzeMigration(sql: string): Promise<MigrationAnalysis> {
    const trimmed = sql.trim();
    if (!trimmed) {
      return {
        operation: null,
        status: 'Invalid',
        message: 'SQL statement cannot be empty.',
      };
    }

    const res = await requestJson<{
      operation: 'DROP_COLUMN' | 'ADD_COLUMN' | 'ALTER_COLUMN' | 'RENAME_COLUMN' | null;
      table?: string;
      column?: string;
      data_type?: string;
      clause?: string;
      new_type?: string;
      old_column?: string;
      new_column?: string;
      message?: string;
    }>('/api/migrations/analyze', {
      method: 'POST',
      body: JSON.stringify({ sql: trimmed }),
    });

    if (res.ok && res.data && res.data.operation) {
      const d = res.data;
      const targetCol = d.column || d.old_column || '';
      return {
        operation: d.operation,
        table: d.table,
        column: targetCol,
        data_type: d.data_type,
        clause: d.clause,
        new_type: d.new_type,
        old_column: d.old_column,
        new_column: d.new_column,
        changed_object: d.table && targetCol ? `${d.table}.${targetCol}` : undefined,
        status: 'Detected',
        message: d.message || `${d.operation} detected on table '${d.table}'.`,
      };
    }

    if (!res.isBackendOffline && res.status === 422) {
      return {
        operation: null,
        status: 'Unsupported',
        message: res.error || 'Unsupported migration operation.',
      };
    }

    throw new Error(
      res.isBackendOffline
        ? 'Unable to connect to DBScope backend server. Ensure FastAPI is running on port 8000.'
        : res.error || 'Migration analysis failed.'
    );
  },

  getLastAnalyzedSql(): string | null {
    try {
      return localStorage.getItem('dbscope_last_analyzed_sql');
    } catch {
      return null;
    }
  },

  setLastAnalyzedSql(sql: string): void {
    try {
      if (sql && sql.trim()) {
        localStorage.setItem('dbscope_last_analyzed_sql', sql.trim());
      } else {
        localStorage.removeItem('dbscope_last_analyzed_sql');
      }
    } catch {
      // localStorage unavailable
    }
  },

  /**
   * Perform unified multi-tier change analysis across DB catalog and application AST.
   */
  async analyzeUnified(sql: string, dbConfig?: DatabaseConfig): Promise<UnifiedAnalysisResult> {
    const trimmed = sql.trim();
    const payload = {
      sql: trimmed,
      host: dbConfig?.host,
      port: dbConfig?.port,
      database: dbConfig?.database,
      username: dbConfig?.username,
      password: dbConfig?.password && !dbConfig.password.startsWith('•') ? dbConfig.password : undefined,
    };

    const res = await requestJson<UnifiedAnalysisResult>('/api/dependencies/unified', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res.ok && res.data) {
      this.setLastAnalyzedSql(trimmed);
      return res.data;
    }

    throw new Error(
      res.isBackendOffline
        ? 'Unable to connect to DBScope backend server. Ensure FastAPI is running on port 8000.'
        : res.error || 'Unified migration analysis failed.'
    );
  },
};
