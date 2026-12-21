import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Database,
  Server,
  RefreshCw,
  Play,
  Network,
  Flame,
  ArrowRight,
  Layers,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { scannerService } from '../services/scannerService';
import { migrationService } from '../services/migrationService';
import { riskService } from '../services/riskService';
import type {
  DatabaseConfig,
  UnifiedAnalysisResult,
  RiskAssessment as RiskType,
  SchemaMetadata,
} from '../types';

export const Overview: React.FC = () => {
  const navigate = useNavigate();

  // Active Environment Context
  const [dbConfig, setDbConfig] = useState<DatabaseConfig>(() =>
    scannerService.getActiveDbConfig()
  );
  const [activeSource, setActiveSource] = useState<{
    name: string;
    size: string;
  } | null>(() => scannerService.getActiveSource());
  const [schemaMetadata, setSchemaMetadata] = useState<SchemaMetadata | null>(() =>
    scannerService.getActiveSchemaMetadata()
  );

  // Live Telemetry States
  const [unifiedData, setUnifiedData] = useState<UnifiedAnalysisResult | null>(() => {
    return scannerService.getActiveTelemetry()?.unified || null;
  });
  const [riskData, setRiskData] = useState<RiskType | null>(() => {
    return scannerService.getActiveTelemetry()?.risk || null;
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);

  // Interactive Stage Selector in Activity Overview
  const [selectedStage, setSelectedStage] = useState<'DDL' | 'CAT' | 'AST' | 'BLST' | 'GATE'>('AST');

  // Load real telemetry on mount using active target & DB config
  useEffect(() => {
    let isMounted = true;
    const activeDb = scannerService.getActiveDbConfig();
    const activeTarget = scannerService.getActiveAnalysisTarget();
    setDbConfig(activeDb);
    setActiveSource(scannerService.getActiveSource());
    setSchemaMetadata(scannerService.getActiveSchemaMetadata());

    async function loadTelemetry() {
      setLoading(true);
      setTelemetryError(null);

      try {
        // 1. Inspect live catalog only if DB host & database are configured (and password is present or omitted)
        if (activeDb.host && activeDb.database) {
          const catRes = await scannerService.scanDatabaseSchema(activeDb);
          if (isMounted && catRes.success && catRes.schemaData) {
            setSchemaMetadata(catRes.schemaData);
          }
        }

        // 2. Active SQL statement from session target or default sample statement
        const activeSql =
          activeTarget.sql ||
          migrationService.getLastAnalyzedSql() ||
          'ALTER TABLE users DROP COLUMN email;';

        // 3. Run unified change impact analysis + risk assessment
        const uniRes = await migrationService.analyzeUnified(activeSql, activeDb);
        if (!isMounted) return;
        setUnifiedData(uniRes);

        const changedObj = uniRes.graph?.changed_object || activeTarget.changedObject || 'users.email';
        const rRes = await riskService.getRiskAssessment(changedObj, activeDb, activeSql);
        if (!isMounted) return;
        setRiskData(rRes);

        scannerService.saveActiveTelemetry({
          sql: activeSql,
          changedObject: changedObj,
          unified: uniRes,
          risk: rRes,
          updatedAt: new Date().toLocaleTimeString(),
        });
      } catch (err) {
        if (isMounted) {
          setTelemetryError(
            err instanceof Error
              ? err.message
              : 'Unable to load backend analysis telemetry.'
          );
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadTelemetry();

    return () => {
      isMounted = false;
    };
  }, []);

  // Derive live metrics strictly from backend results
  const targetObject =
    riskData?.changed_object ||
    unifiedData?.graph?.changed_object ||
    scannerService.getActiveAnalysisTarget().changedObject;
  const targetTable = targetObject.split('.')[0] || 'users';
  const activeOp =
    riskData?.operation || unifiedData?.migration?.operation || 'DROP_COLUMN';
  const impactScore = riskData?.impactScore ?? 0;
  const likelihoodScore = riskData?.likelihoodScore ?? 0;
  const rawRiskScore = riskData?.rawScore ?? riskData?.score ?? 0;
  const riskLevel = riskData?.riskLevel || 'LOW';
  const backendAction = riskData?.action || 'REVIEW';
  const policyGate =
    riskLevel === 'CRITICAL' || rawRiskScore >= 8.0
      ? 'BLOCK'
      : backendAction === 'ALLOW'
      ? 'ALLOW'
      : 'REVIEW';

  const deps = unifiedData?.application_dependencies || [];
  const ormDeps = deps.filter((d) => d.type === 'orm_model');
  const schemaDeps = deps.filter((d) => d.type === 'pydantic_schema');
  const routeDeps = deps.filter((d) => d.type === 'fastapi_route');
  const affectedLayers = riskData?.affectedLayers || [
    'DATABASE',
    ...(ormDeps.length ? ['ORM_MODEL'] : []),
    ...(schemaDeps.length ? ['PYDANTIC_SCHEMA'] : []),
    ...(routeDeps.length ? ['FASTAPI_ROUTE'] : []),
  ];
  const graphSummary = unifiedData?.graph?.summary;
  const dbVerif = unifiedData?.database_verification;

  // Supported DDL Operations with Backend Base Impact Rules (RiskAssessmentService)
  const ddlOperations = [
    {
      operation: 'DROP COLUMN',
      baseImpact: 3,
      isActive: activeOp === 'DROP_COLUMN',
      color: '#ef4444',
    },
    {
      operation: 'RENAME COLUMN',
      baseImpact: 3,
      isActive: activeOp === 'RENAME_COLUMN',
      color: '#f59e0b',
    },
    {
      operation: 'ALTER COLUMN',
      baseImpact: 2,
      isActive: activeOp === 'ALTER_COLUMN',
      color: '#d97706',
    },
    {
      operation: 'ADD COLUMN',
      baseImpact: 1,
      isActive: activeOp === 'ADD_COLUMN',
      color: '#10b981',
    },
  ];

  // Pipeline Stages Info grounded in real analysis state
  const stageDetails: Record<
    'DDL' | 'CAT' | 'AST' | 'BLST' | 'GATE',
    { title: string; subtitle: string; status: string; statusColor: string }
  > = {
    DDL: {
      title: 'DDL AST Parser',
      subtitle: `${activeOp} ON ${targetObject}`,
      status: activeOp === 'DROP_COLUMN' ? 'Destructive' : activeOp === 'ADD_COLUMN' ? 'Additive' : 'Modification',
      statusColor:
        activeOp === 'DROP_COLUMN'
          ? 'bg-rose-50 text-rose-700 border-rose-200'
          : activeOp === 'ADD_COLUMN'
          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
          : 'bg-amber-50 text-amber-800 border-amber-200',
    },
    CAT: {
      title: 'PostgreSQL Catalog',
      subtitle: dbVerif?.is_live_db
        ? `${dbConfig.database || 'postgres'}.${targetTable} (${dbVerif.column_exists ? 'column verified' : 'column absent'})`
        : schemaMetadata
        ? `${dbConfig.database || 'db'}: ${schemaMetadata.total_tables} tables, ${schemaMetadata.total_columns} cols`
        : 'No live DB credentials — AST reference check',
      status: dbVerif?.is_live_db ? 'Verified Read-Only' : 'Reference Mode',
      statusColor: dbVerif?.is_live_db
        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
        : 'bg-slate-100 text-slate-700 border-slate-200',
    },
    AST: {
      title: 'Python AST Lineage',
      subtitle:
        deps.length > 0
          ? `${deps[0].file}:${deps[0].line}${deps[1] ? ` & ${deps[1].file}:${deps[1].line}` : ''}`
          : `0 AST references found for ${targetObject}`,
      status: deps.length > 0 ? `${deps.length} Bound Refs` : 'No Refs Found',
      statusColor:
        deps.length > 0
          ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
          : 'bg-emerald-50 text-emerald-800 border-emerald-200',
    },
    BLST: {
      title: 'Multi-Tier Blast Radius',
      subtitle: `${affectedLayers.length} layer(s): ${affectedLayers.join(' → ')}`,
      status: `${graphSummary?.total_nodes ?? 3} Nodes`,
      statusColor:
        affectedLayers.length >= 4
          ? 'bg-amber-50 text-amber-800 border-amber-200'
          : 'bg-emerald-50 text-emerald-800 border-emerald-200',
    },
    GATE: {
      title: 'CI/CD Policy Gate',
      subtitle: riskData
        ? `Score ${rawRiskScore.toFixed(1)}/10 (${riskLevel}) · Action: ${backendAction}`
        : 'Awaiting risk calculation',
      status: `Gate: ${policyGate}`,
      statusColor:
        policyGate === 'ALLOW'
          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
          : 'bg-rose-50 text-rose-700 border-rose-200',
    },
  };

  // Downstream Impact Entities built dynamically from real backend output
  const baselineSeverity =
    riskLevel === 'CRITICAL' ? 'CRITICAL' : riskLevel === 'HIGH' ? 'HIGH' : riskLevel === 'MEDIUM' ? 'MEDIUM' : 'LOW';

  const impactEntities = [
    {
      no: '№1',
      name: targetObject,
      layer: 'PostgreSQL Physical Column',
      file: `${dbVerif?.is_live_db ? 'Live' : 'Catalog'} public.${targetTable}${dbVerif?.data_type ? ` (${dbVerif.data_type})` : ''}`,
      penetrationPercent: 25,
      mechanism: `Target DDL ${activeOp} operation on database schema`,
      severity: baselineSeverity,
      path: '/analyze',
    },
    ...deps.map((dep, idx) => {
      const isRoute = dep.type === 'fastapi_route';
      const isSchema = dep.type === 'pydantic_schema';
      const depth = isRoute ? 100 : isSchema ? 75 : 50;
      const layerLabel = isRoute
        ? 'FastAPI Public Route'
        : isSchema
        ? 'Pydantic Schema Contract'
        : 'SQLAlchemy ORM / Query';
      const itemSeverity =
        activeOp === 'ADD_COLUMN'
          ? 'LOW'
          : isRoute
          ? riskLevel === 'CRITICAL'
            ? 'CRITICAL'
            : 'HIGH'
          : 'HIGH';
      const targetPath = isRoute ? '/risk' : isSchema ? '/impact' : '/graph';

      return {
        no: `№${idx + 2}`,
        name: dep.name,
        layer: layerLabel,
        file: `${dep.file}:${dep.line}`,
        penetrationPercent: depth,
        mechanism: dep.relationship || dep.description || 'AST reference binding',
        severity: itemSeverity,
        path: targetPath,
      };
    }),
  ];

  return (
    <div className="space-y-6">
      {telemetryError && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 flex items-start gap-3 text-xs">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold block text-rose-800">Backend Telemetry Unavailable</span>
            <p className="mt-0.5 text-rose-700 leading-relaxed">{telemetryError}</p>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MAIN TWO-COLUMN BENTO GRID (Preserved Forest Canopy Rhythm)               */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: 8 Columns */}
        <div className="lg:col-span-8 space-y-6">
          {/* ROW 1: Dark Pine Card + Warm Amber Card */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* CARD 1: Dark Pine Card — Operation Severity Matrix */}
            <div className="pine-card-bg p-6 rounded-[28px] flex flex-col justify-between shadow-xl relative overflow-hidden min-h-[340px]">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-white tracking-tight">
                    Operation Severity Matrix
                  </h2>
                  <p className="text-[11px] text-white/60 mt-0.5">
                    Static AST blast-radius scaling
                  </p>
                </div>
                <button
                  onClick={() => navigate('/graph')}
                  className="text-xs text-white/70 hover:text-white transition-colors cursor-pointer flex items-center gap-1"
                >
                  <span>Details</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              {/* Glowing SVG Wave Chart with Peak Tooltip */}
              <div className="my-3 relative">
                <div className="h-28 w-full relative flex items-center">
                  <svg
                    className="w-full h-24 overflow-visible"
                    viewBox="0 0 320 90"
                    preserveAspectRatio="none"
                  >
                    <defs>
                      <linearGradient id="curveGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10b981" stopOpacity="0.3" />
                        <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                      </linearGradient>
                    </defs>

                    <path
                      d="M 10 75 C 60 70, 110 50, 160 40 C 210 30, 250 20, 310 12 L 310 85 L 10 85 Z"
                      fill="url(#curveGradient)"
                    />
                    <path
                      d="M 10 80 C 70 78, 140 68, 200 58 C 250 50, 280 44, 310 38"
                      fill="none"
                      stroke="rgba(255, 255, 255, 0.18)"
                      strokeWidth="1.5"
                      strokeDasharray="3 3"
                    />
                    <path
                      d="M 10 75 C 60 70, 110 50, 160 40 C 210 30, 250 20, 310 12"
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="2.5"
                    />
                    <circle
                      cx="200"
                      cy="29"
                      r="4"
                      fill="#ffffff"
                      stroke="#10b981"
                      strokeWidth="2"
                    />
                  </svg>

                  <div className="absolute top-1 left-[52%] -translate-x-1/2 px-2.5 py-1 rounded-full bg-white text-slate-900 text-[10px] font-bold shadow-md flex items-center gap-1.5 whitespace-nowrap">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    <span>
                      {riskData ? `${impactScore} / 5 Impact` : loading ? 'Analyzing...' : 'Unavailable'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[10px] text-white/50 font-mono px-1">
                  <span>Tier 1 Catalog</span>
                  <span>Tier 2 ORM</span>
                  <span>Tier 4 Route</span>
                </div>
              </div>

              {/* DDL Impact Rules List */}
              <div className="space-y-2 pt-2 border-t border-white/10">
                {ddlOperations.slice(0, 3).map((op) => (
                  <div key={op.operation} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: op.color }}
                        />
                        <span className="font-mono text-[11px] font-bold text-white">
                          {op.operation}
                        </span>
                        {op.isActive && (
                          <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-emerald-400/20 text-emerald-300 border border-emerald-400/30">
                            ACTIVE
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-white/70">
                        Base: {op.baseImpact}/5
                      </span>
                    </div>

                    <div className="w-full h-1 bg-white/10 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${(op.baseImpact / 5) * 100}%`,
                          backgroundColor: op.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* CARD 2: Warm Amber Card — Policy Gate */}
            <div className="amber-card-bg p-6 rounded-[28px] flex flex-col justify-between shadow-xl min-h-[340px]">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-950 tracking-tight">
                    Critical Policy Gate
                  </h2>
                  <p className="text-[11px] text-slate-900/70 mt-0.5">
                    Impact × Likelihood decomposition
                  </p>
                </div>
                <button
                  onClick={() => navigate('/risk')}
                  className="text-xs font-semibold text-slate-900/80 hover:text-slate-950 transition-colors cursor-pointer flex items-center gap-1"
                >
                  <span>See All</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              <div className="space-y-2.5 my-2">
                {/* Row 1: Active DDL Target */}
                <div className="bg-white/80 rounded-2xl p-2.5 flex items-center justify-between gap-3 shadow-2xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-full bg-white shadow-xs flex items-center justify-center text-rose-600 shrink-0">
                      <Flame className="w-4 h-4" />
                    </div>
                    <div className="truncate">
                      <div className="text-xs font-bold text-slate-950 truncate">
                        {activeOp} {targetObject}
                      </div>
                      <div className="text-[10px] text-slate-700/80 truncate">
                        {riskData
                          ? `Impact: ${impactScore}/5 · ${deps.length} code ref(s)`
                          : 'Waiting for analysis'}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`w-6 h-6 rounded-full text-white text-[11px] font-bold flex items-center justify-center shrink-0 ${
                      policyGate === 'ALLOW' ? 'bg-emerald-600' : 'bg-slate-950'
                    }`}
                  >
                    {policyGate === 'ALLOW' ? '✓' : '✕'}
                  </span>
                </div>

                {/* Row 2: Architectural Layers */}
                <div className="bg-white/80 rounded-2xl p-2.5 flex items-center justify-between gap-3 shadow-2xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-full bg-white shadow-xs flex items-center justify-center text-blue-600 shrink-0">
                      <Layers className="w-4 h-4" />
                    </div>
                    <div className="truncate">
                      <div className="text-xs font-bold text-slate-950 truncate">
                        {affectedLayers.length} Architectural Tier{affectedLayers.length === 1 ? '' : 's'}
                      </div>
                      <div className="text-[10px] text-slate-700/80 truncate">
                        {affectedLayers.join(' → ')}
                      </div>
                    </div>
                  </div>
                  <span className="w-6 h-6 rounded-full bg-emerald-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                    ✓
                  </span>
                </div>

                {/* Row 3: Public Consumer Endpoint */}
                <div className="bg-white/80 rounded-2xl p-2.5 flex items-center justify-between gap-3 shadow-2xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-full bg-white shadow-xs flex items-center justify-center text-rose-600 shrink-0">
                      <Server className="w-4 h-4" />
                    </div>
                    <div className="truncate">
                      <div className="text-xs font-bold text-slate-950 truncate">
                        {routeDeps.length > 0
                          ? routeDeps.length === 1
                            ? `${routeDeps[0].name} Route`
                            : `${routeDeps.length} FastAPI Routes`
                          : 'No Exposed API Routes'}
                      </div>
                      <div className="text-[10px] text-slate-700/80 truncate">
                        Likelihood: {likelihoodScore}/5 · Level: {riskLevel}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-mono font-extrabold px-2 py-0.5 rounded-full text-white shrink-0 ${
                      policyGate === 'ALLOW' ? 'bg-emerald-700' : 'bg-slate-950'
                    }`}
                  >
                    {policyGate}
                  </span>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-950/15 flex items-center justify-between text-xs text-slate-950 font-medium">
                <span className="text-[11px] font-mono">
                  {riskData ? (
                    <>
                      ({impactScore} × {likelihoodScore}) ÷ 2.5 ={' '}
                      <strong>{rawRiskScore.toFixed(1)}/10</strong>
                    </>
                  ) : (
                    'Formula: (Impact × Likelihood) ÷ 2.5'
                  )}
                </span>
                <span
                  onClick={() => navigate('/plan')}
                  className="font-bold underline cursor-pointer text-slate-950 hover:text-slate-800 text-[11px]"
                >
                  Rollout Plan →
                </span>
              </div>
            </div>
          </div>

          {/* ROW 2: Wide Card Below Them — Downstream Impact Matrix */}
          <div className="bg-white border border-[#e2e7e2] rounded-[28px] p-6 sm:p-7 shadow-xs">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="text-lg font-extrabold tracking-tight text-[#122119]">
                  Downstream Impact Matrix
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Live AST trace for <span className="font-mono font-semibold text-slate-700">{targetObject}</span> ({deps.length} downstream code reference{deps.length === 1 ? '' : 's'})
                </p>
              </div>
              <button
                onClick={() => navigate('/graph')}
                className="text-xs font-semibold text-emerald-800 hover:text-emerald-950 transition-colors cursor-pointer"
              >
                Explore Lineage Graph →
              </button>
            </div>

            {/* Table Header Row */}
            <div className="hidden md:grid grid-cols-12 gap-4 px-4 py-2 text-[10px] font-bold text-slate-400 uppercase tracking-wider border-b border-gray-100">
              <div className="col-span-1">№</div>
              <div className="col-span-2 text-center">STACK DEPTH</div>
              <div className="col-span-3">AFFECTED ENTITY</div>
              <div className="col-span-3">LAYER TYPE & FILE</div>
              <div className="col-span-2">SEVERITY</div>
              <div className="col-span-1 text-right">ACTION</div>
            </div>

            {/* Table Rows with Radial Arc Gauges */}
            <div className="divide-y divide-gray-100">
              {impactEntities.map((item) => (
                <div
                  key={`${item.no}-${item.name}`}
                  className="py-3.5 px-2 flex flex-col md:grid md:grid-cols-12 md:items-center gap-3 hover:bg-slate-50/60 rounded-xl transition-colors"
                >
                  <div className="md:col-span-1 flex items-center justify-between md:justify-start">
                    <span className="text-lg font-bold font-serif text-[#122119]">
                      {item.no}
                    </span>
                    <span className="md:hidden text-xs font-semibold text-slate-500 font-mono">
                      {item.name}
                    </span>
                  </div>

                  <div className="md:col-span-2 flex items-center justify-center">
                    <div className="relative w-14 h-9 flex items-center justify-center">
                      <svg className="w-14 h-10 overflow-visible" viewBox="0 0 60 36">
                        <path
                          d="M 6 30 A 24 24 0 0 1 54 30"
                          fill="none"
                          stroke="#e5eae5"
                          strokeWidth="5"
                          strokeLinecap="round"
                        />
                        <path
                          d="M 6 30 A 24 24 0 0 1 54 30"
                          fill="none"
                          stroke={
                            item.severity === 'LOW'
                              ? '#10b981'
                              : item.penetrationPercent === 100
                              ? '#ef4444'
                              : item.penetrationPercent >= 75
                              ? '#f59e0b'
                              : item.penetrationPercent >= 50
                              ? '#3b82f6'
                              : '#10b981'
                          }
                          strokeWidth="5"
                          strokeLinecap="round"
                          strokeDasharray="75"
                          strokeDashoffset={75 - (75 * item.penetrationPercent) / 100}
                        />
                      </svg>
                      <span className="absolute bottom-0 text-[10px] font-bold text-slate-900 font-mono">
                        {item.penetrationPercent}%
                      </span>
                    </div>
                  </div>

                  <div className="md:col-span-3">
                    <div className="text-xs font-mono font-bold text-slate-900 truncate" title={item.name}>
                      {item.name}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate mt-0.5" title={item.mechanism}>
                      {item.mechanism}
                    </div>
                  </div>

                  <div className="md:col-span-3">
                    <div className="text-xs font-medium text-slate-800">{item.layer}</div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate" title={item.file}>
                      {item.file}
                    </div>
                  </div>

                  <div className="md:col-span-2">
                    <span
                      className={`text-[9px] font-mono uppercase px-2 py-0.5 rounded-full font-bold border ${
                        item.severity === 'CRITICAL'
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : item.severity === 'HIGH' || item.severity === 'MEDIUM'
                          ? 'bg-amber-50 text-amber-700 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      {item.severity}
                    </span>
                  </div>

                  <div className="md:col-span-1 flex justify-end">
                    <button
                      onClick={() => navigate(item.path)}
                      className="px-4 py-1 rounded-full bg-[#1c4e35] hover:bg-[#143d2a] text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer text-center"
                    >
                      Inspect
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: 4 Columns — Activity Overview */}
        <div className="lg:col-span-4">
          <div className="bg-[#e6efe6] border border-[#d6e3d6] rounded-[28px] p-6 sm:p-7 flex flex-col justify-between shadow-xs min-h-[710px]">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-[#122119] tracking-tight">
                    Activity Overview
                  </h2>
                  {loading && (
                    <RefreshCw className="w-3 h-3 animate-spin text-emerald-800" />
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  5-tier pipeline execution telemetry
                </p>
              </div>
              <button
                onClick={() => navigate('/scanner')}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer flex items-center gap-1"
              >
                <span>Details</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {/* Stage Selector Pills */}
            <div className="my-4 flex items-center justify-between gap-1 bg-white/60 p-1.5 rounded-full border border-[#d6e3d6]/60">
              {(['DDL', 'CAT', 'AST', 'BLST', 'GATE'] as const).map((stage) => {
                const isActive = selectedStage === stage;
                return (
                  <button
                    key={stage}
                    onClick={() => setSelectedStage(stage)}
                    className={`px-3 py-1 rounded-full text-xs transition-all cursor-pointer ${
                      isActive
                        ? 'bg-[#13281c] text-white font-bold shadow-xs'
                        : 'text-slate-600 hover:text-slate-950 font-medium'
                    }`}
                  >
                    {stage}
                  </button>
                );
              })}
            </div>

            {/* Activity Wave Line Chart */}
            <div className="my-2 relative">
              <div className="h-28 w-full relative flex items-center justify-center">
                <svg
                  className="w-full h-24 overflow-visible"
                  viewBox="0 0 280 80"
                  preserveAspectRatio="none"
                >
                  <line x1="0" y1="40" x2="280" y2="40" stroke="#cddbcd" strokeWidth="1" strokeDasharray="3 3" />
                  <path
                    d="M 5 55 C 45 65, 70 25, 110 45 C 150 65, 180 15, 220 35 C 250 50, 265 30, 275 40"
                    fill="none"
                    stroke="#3d5045"
                    strokeWidth="2"
                  />
                  <circle cx="110" cy="45" r="4.5" fill="#f6b93b" stroke="#13281c" strokeWidth="1.5" />
                </svg>

                <div className="absolute top-2 left-1/3 px-2.5 py-0.5 rounded-full bg-white border border-gray-200 text-slate-900 text-[10px] font-bold shadow-xs flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#f6b93b]" />
                  <span>{selectedStage} Stage</span>
                </div>
              </div>

              <div className="flex justify-between text-[10px] font-mono text-slate-500 px-1">
                <span>DDL</span>
                <span>CAT</span>
                <span>AST</span>
                <span>GRAPH</span>
                <span>RISK</span>
              </div>
            </div>

            {/* Selected Stage Detail Insight Box */}
            <div className="my-2 p-3 rounded-2xl bg-white/80 border border-[#d6e3d6] shadow-2xs">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-900">
                  {stageDetails[selectedStage].title}
                </span>
                <span
                  className={`text-[9px] font-semibold px-2 py-0.5 rounded-full border ${stageDetails[selectedStage].statusColor}`}
                >
                  {stageDetails[selectedStage].status}
                </span>
              </div>
              <p className="text-[11px] text-slate-600 mt-1 font-mono truncate" title={stageDetails[selectedStage].subtitle}>
                {stageDetails[selectedStage].subtitle}
              </p>
            </div>

            {/* Pipeline Event Rows driven by live session results */}
            <div className="space-y-2.5 my-2">
              <div className="bg-white/80 rounded-2xl p-3 flex items-center justify-between gap-3 shadow-2xs border border-white/60">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">DDL AST Parser</div>
                  <div className="text-[10px] text-slate-500 mt-0.5 font-mono truncate">
                    {activeOp} · {targetObject}
                  </div>
                </div>
                <span className="text-[10px] font-medium px-2.5 py-1 rounded-full bg-white text-emerald-800 border border-emerald-200 shadow-2xs shrink-0">
                  {unifiedData ? 'Parsed' : loading ? 'Running' : 'Pending'}
                </span>
              </div>

              <div className="bg-white/80 rounded-2xl p-3 flex items-center justify-between gap-3 shadow-2xs border border-white/60">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">Static Lineage Trace</div>
                  <div className="text-[10px] text-slate-500 mt-0.5 font-mono truncate">
                    {graphSummary
                      ? `${graphSummary.total_nodes} nodes · ${graphSummary.total_edges} edges`
                      : `${deps.length} code references`}
                  </div>
                </div>
                <span className="text-[10px] font-medium px-2.5 py-1 rounded-full bg-white text-indigo-700 border border-indigo-200 shadow-2xs shrink-0">
                  {unifiedData ? 'Verified' : 'Pending'}
                </span>
              </div>

              <div className="bg-white/80 rounded-2xl p-3 flex items-center justify-between gap-3 shadow-2xs border border-white/60">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">CI/CD Policy Gate</div>
                  <div className="text-[10px] text-slate-500 mt-0.5 font-mono truncate">
                    {riskData ? `Score ${rawRiskScore.toFixed(1)}/10 (${riskLevel})` : 'Awaiting evaluation'}
                  </div>
                </div>
                <span
                  className={`text-[10px] font-medium px-2.5 py-1 rounded-full bg-white border shadow-2xs shrink-0 inline-flex items-center gap-1 ${
                    policyGate === 'ALLOW'
                      ? 'text-emerald-700 border-emerald-200'
                      : 'text-rose-700 border-rose-200'
                  }`}
                >
                  {policyGate === 'ALLOW' && <CheckCircle2 className="w-3 h-3" />}
                  <span>{policyGate === 'ALLOW' ? 'Allowed' : policyGate === 'BLOCK' ? 'Blocked' : 'Review'}</span>
                </span>
              </div>
            </div>

            {/* Bottom Environment Status & Action */}
            <div className="pt-3 border-t border-[#d6e3d6] space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-[#1c4e35]" />
                  <strong className="text-slate-900 font-mono text-[11px]">
                    {dbConfig.database
                      ? `${dbConfig.database}:${dbConfig.port || 5432}`
                      : 'No DB Connected'}
                  </strong>
                </span>
                <span className="text-[10px] font-mono text-slate-600 bg-white/70 px-2 py-0.5 rounded-full border border-gray-200 truncate max-w-[140px]">
                  {activeSource?.name || 'sample_app (built-in)'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => navigate('/analyze')}
                  className="flex-1 py-2.5 rounded-xl bg-[#1c4e35] hover:bg-[#143d2a] text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Analyze DDL</span>
                </button>
                <button
                  onClick={() => navigate('/graph')}
                  className="px-3 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-[#122119] border border-[#d6e3d6] text-xs font-semibold shadow-xs transition-colors cursor-pointer flex items-center justify-center"
                  title="Open Dependency Graph"
                >
                  <Network className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
