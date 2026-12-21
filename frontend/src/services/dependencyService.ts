import { requestJson } from './api';
import type { DatabaseConfig, DependencyGraphData, DependencyItem } from '../types';

export const dependencyService = {
  /**
   * Fetch interactive dependency graph nodes & edges from backend POST /api/dependencies/graph.
   */
  async getDependencyGraph(
    changedObject: string = 'users.email',
    dbConfig?: DatabaseConfig,
    sql?: string
  ): Promise<DependencyGraphData> {
    const payload: Record<string, unknown> = {
      changed_object: changedObject,
      sql: sql && sql.trim() ? sql.trim() : undefined,
      host: dbConfig?.host,
      port: dbConfig?.port,
      database: dbConfig?.database,
      username: dbConfig?.username,
      password: dbConfig?.password && !dbConfig.password.startsWith('•') ? dbConfig.password : undefined,
    };

    const res = await requestJson<DependencyGraphData>('/api/dependencies/graph', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res.ok && res.data) {
      return res.data;
    }

    throw new Error(
      res.isBackendOffline
        ? 'Unable to connect to DBScope backend server. Ensure FastAPI is running on port 8000.'
        : res.error || 'Failed to generate dependency graph.'
    );
  },

  /**
   * Extract raw code dependencies for a changed database object.
   */
  async getDependencies(changedObject: string = 'users.email'): Promise<{ changed_object: string; dependencies: DependencyItem[] }> {
    const res = await requestJson<{ changed_object: string; dependencies: DependencyItem[] }>('/api/dependencies/extract', {
      method: 'POST',
      body: JSON.stringify({ changed_object: changedObject }),
    });

    if (res.ok && res.data) {
      return res.data;
    }

    throw new Error(
      res.isBackendOffline
        ? 'Unable to connect to DBScope backend server. Ensure FastAPI is running on port 8000.'
        : res.error || 'Failed to extract dependencies.'
    );
  },
};
