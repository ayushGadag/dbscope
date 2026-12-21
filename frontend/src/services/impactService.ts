import { requestJson } from './api';
import type { DatabaseConfig, ImpactComponent, ImpactResult } from '../types';

export const impactService = {
  /**
   * Perform database change impact analysis via backend POST /api/impact/analyze.
   */
  async getImpactAnalysis(
    changedObject: string = 'users.email',
    dbConfig?: DatabaseConfig,
    sql?: string
  ): Promise<ImpactResult> {
    const payload = {
      changed_object: changedObject,
      sql: sql && sql.trim() ? sql.trim() : undefined,
      host: dbConfig?.host,
      port: dbConfig?.port,
      database: dbConfig?.database,
      username: dbConfig?.username,
      password: dbConfig?.password && !dbConfig.password.startsWith('•') ? dbConfig.password : undefined,
    };

    const res = await requestJson<{
      operation: string;
      database_object: string;
      changed_object: string;
      table: string;
      column?: string;
      affected_tables?: string[];
      affected_columns?: string[];
      impact_categories?: string[];
      dependency_count: number;
      explanation: string;
      dependencies: Array<{
        name: string;
        type: 'orm_model' | 'pydantic_schema' | 'fastapi_route';
        file: string;
        line: number;
        relationship?: string;
        description?: string;
      }>;
    }>('/api/impact/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res.ok && res.data) {
      const op = (res.data.operation || '').toUpperCase();
      const deps = res.data.dependencies || [];
      const components: ImpactComponent[] = deps.map((d) => ({
        component: d.name,
        type: (d.type as 'orm_model' | 'pydantic_schema' | 'fastapi_route') || 'orm_model',
        file: d.file || 'models.py',
        line: d.line || 1,
        relationship: d.relationship || d.description || 'Code reference binding',
        severity: (
          op === 'ADD_COLUMN'
            ? 'Low'
            : d.type === 'fastapi_route' || d.type === 'orm_model'
            ? 'High'
            : 'Medium'
        ) as 'High' | 'Medium' | 'Low',
      }));

      return {
        changed_object: res.data.changed_object || changedObject,
        affectedCount: res.data.dependency_count ?? components.length,
        components,
        operation: res.data.operation,
        explanation: res.data.explanation,
        impactCategories: res.data.impact_categories || ['DATABASE'],
        affectedTables: res.data.affected_tables || [],
        affectedColumns: res.data.affected_columns || [],
      };
    }

    throw new Error(
      res.isBackendOffline
        ? 'Unable to connect to DBScope backend server. Ensure FastAPI is running on port 8000.'
        : res.error || 'Failed to compute impact analysis.'
    );
  },
};
