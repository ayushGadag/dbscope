import { requestJson } from './api';
import type { DatabaseConfig, RiskAssessment, RiskEvidence } from '../types';

export const riskService = {
  /**
   * Perform database change risk assessment via backend POST /api/risk/analyze.
   */
  async getRiskAssessment(
    changedObject: string = 'users.email',
    dbConfig?: DatabaseConfig,
    sql?: string
  ): Promise<RiskAssessment> {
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
      risk_score: number;
      impact_score: number;
      likelihood_score: number;
      risk_level: string;
      recommended_action: string;
      affected_components: string[];
      affected_layers: string[];
      reasons: string[];
      operation: string;
      database_object: string;
      table: string;
      column?: string;
      dependency_count: number;
      impact_factors: string[];
      likelihood_factors: string[];
      limitations?: string[];
    }>('/api/risk/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res.ok && res.data) {
      const d = res.data;
      const rawFactors = [...(d.reasons || []), ...(d.impact_factors || []), ...(d.likelihood_factors || [])];
      const factors = Array.from(new Set(rawFactors));

      const evidence: RiskEvidence[] = (d.affected_components || []).map((comp) => {
        const isRoute = comp.includes('/') || comp.includes('GET') || comp.includes('POST') || comp.includes('PUT') || comp.includes('DELETE') || comp.includes('PATCH');
        const isSchema = comp.includes('Response') || comp.includes('Schema') || comp.includes('DTO') || comp.includes('Request');
        return {
          category: isRoute ? 'API Route Contract' : isSchema ? 'Pydantic Schema' : 'ORM Model / Query',
          title: comp,
          detail: `Downstream component directly affected by schema alteration on ${d.database_object}.`,
        };
      });

      const normalizedLevel = (d.risk_level || 'HIGH').toUpperCase() as 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

      return {
        changed_object: d.database_object || changedObject,
        riskLevel: normalizedLevel,
        score: d.risk_score,
        impactScore: d.impact_score,
        likelihoodScore: d.likelihood_score,
        rawScore: d.risk_score,
        reasons: d.reasons || [],
        action: d.recommended_action || 'REVIEW',
        affectedLayers: d.affected_layers || [],
        operation: d.operation || 'DROP_COLUMN',
        impactFactors: d.impact_factors || [],
        likelihoodFactors: d.likelihood_factors || [],
        limitations: d.limitations || [],
        factors: factors.length > 0 ? factors : [`Affected downstream dependencies: ${d.dependency_count}`],
        evidence,
        recommendation:
          d.recommended_action === 'ALLOW'
            ? 'Safe migration change. Low risk score allows proceeding without blocking application deployment.'
            : `Decision Gate: Review Required. ${d.reasons?.[0] || 'Direct schema execution affects downstream application components and requires coordinated deployment.'}`,
      };
    }

    throw new Error(
      res.isBackendOffline
        ? 'Unable to connect to DBScope backend server. Ensure FastAPI is running on port 8000.'
        : res.error || 'Failed to compute risk assessment.'
    );
  },
};
