import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  ArrowRight,
  Database,
  Layers,
  FileCode,
  Globe,
  RefreshCw,
} from 'lucide-react';
import { impactService } from '../services/impactService';
import { riskService } from '../services/riskService';
import { scannerService } from '../services/scannerService';
import type { ImpactResult, RiskAssessment } from '../types';
import { RiskBadge } from '../components/ui/RiskBadge';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';

export const ImpactAnalysis: React.FC = () => {
  const navigate = useNavigate();
  const [impactData, setImpactData] = useState<ImpactResult | null>(null);
  const [riskData, setRiskData] = useState<RiskAssessment | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<string>('all');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    const activeDb = scannerService.getActiveDbConfig();
    const activeTarget = scannerService.getActiveAnalysisTarget();
    Promise.all([
      impactService.getImpactAnalysis(activeTarget.changedObject, activeDb, activeTarget.sql),
      riskService.getRiskAssessment(activeTarget.changedObject, activeDb, activeTarget.sql).catch(() => null),
    ])
      .then(([data, risk]) => {
        setImpactData(data);
        setRiskData(risk);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to compute impact analysis.');
        setLoading(false);
      });
  }, []);

  const components = impactData?.components || [];
  const targetObject = impactData?.changed_object || scannerService.getActiveAnalysisTarget().changedObject;

  const filtered = components.filter((comp) => {
    const matchesSearch =
      comp.component.toLowerCase().includes(searchQuery.toLowerCase()) ||
      comp.file.toLowerCase().includes(searchQuery.toLowerCase()) ||
      comp.relationship.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesType =
      selectedType === 'all' ||
      (selectedType === 'orm' && comp.type === 'orm_model') ||
      (selectedType === 'schema' && comp.type === 'pydantic_schema') ||
      (selectedType === 'route' && comp.type === 'fastapi_route');
    return matchesSearch && matchesType;
  });

  const overallSeverity =
    riskData?.riskLevel ||
    (components.some((c) => c.severity === 'High')
      ? 'HIGH'
      : components.some((c) => c.severity === 'Medium')
      ? 'MEDIUM'
      : 'LOW');
  const hasHighSeverity = overallSeverity === 'CRITICAL' || overallSeverity === 'HIGH';
  const hasMediumSeverity = overallSeverity === 'MEDIUM';
  const severityScore = riskData?.score ?? (hasHighSeverity ? 8.0 : hasMediumSeverity ? 4.0 : 0.4);

  return (
    <div className="space-y-6">
      {/* Scope Action Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-700">Target Entity:</span>
          <span className="text-xs font-mono px-3 py-1 bg-white border border-[#e2e7e2] text-slate-900 rounded-full shadow-2xs font-semibold">
            {targetObject}
          </span>
          <span className="text-[11px] text-slate-500 hidden md:inline">
            ({components.length} bound code references)
          </span>
        </div>

        <Button
          variant="primary"
          size="sm"
          rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
          onClick={() => navigate('/risk')}
        >
          Proceed to Risk Assessment
        </Button>
      </div>

      {error ? (
        <div className="p-6 text-center text-rose-700 bg-rose-50 rounded-2xl border border-rose-200 text-xs">
          {error}
        </div>
      ) : loading && !impactData ? (
        <div className="p-12 text-center text-slate-500 bg-white rounded-2xl border border-[#e2e7e2] flex items-center justify-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin text-slate-400" />
          <span className="text-xs">Computing impact matrix across code AST...</span>
        </div>
      ) : (
        <>
          {/* 3 Metric Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-2xl bg-white border border-[#e2e7e2] p-5 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono">
                Target Schema Object
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-base font-semibold font-mono text-slate-900">{targetObject}</span>
                {impactData?.operation && <Badge variant="info">{impactData.operation}</Badge>}
              </div>
              <div className="text-xs text-slate-500">
                {impactData?.affectedTables?.length
                  ? `Tables: ${impactData.affectedTables.join(', ')}`
                  : 'Database schema attribute reference'}
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#e2e7e2] p-5 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono">
                Total Bound References
              </span>
              <div className="text-base font-semibold text-slate-900">
                {components.length} Downstream Components
              </div>
              <div className="text-xs text-slate-500">
                {components.filter((c) => c.type === 'orm_model').length} ORM •{' '}
                {components.filter((c) => c.type === 'pydantic_schema').length} Schema •{' '}
                {components.filter((c) => c.type === 'fastapi_route').length} Route
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#e2e7e2] p-5 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono">
                Severity Rating
              </span>
              <div className="flex items-center gap-2">
                <RiskBadge level={overallSeverity} score={severityScore} showScore />
              </div>
              <div
                className={`text-xs font-medium ${
                  hasHighSeverity
                    ? 'text-rose-600'
                    : hasMediumSeverity
                    ? 'text-amber-600'
                    : 'text-emerald-600'
                }`}
              >
                {hasHighSeverity
                  ? 'Immediate runtime failure without update'
                  : hasMediumSeverity
                  ? 'Advisory refactoring recommended'
                  : 'Low blast radius / safe modification'}
              </div>
            </div>
          </div>

          {(impactData?.explanation || (impactData?.impactCategories && impactData.impactCategories.length > 0)) && (
            <div className="rounded-2xl bg-white border border-[#e2e7e2] p-4 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="text-xs text-slate-700 leading-relaxed">
                <span className="font-semibold text-slate-900 mr-1.5">Impact Propagation:</span>
                {impactData.explanation}
              </div>
              {impactData.impactCategories && impactData.impactCategories.length > 0 && (
                <div className="flex flex-wrap gap-1.5 shrink-0">
                  {impactData.impactCategories.map((cat) => (
                    <span
                      key={cat}
                      className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200"
                    >
                      {cat}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Filter and Search Bar */}
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter components, files, or bindings..."
                className="w-full pl-10 pr-4 py-2 text-xs bg-white text-slate-900 placeholder:text-slate-400 border border-[#e2e7e2] rounded-full focus:outline-none focus:border-[#1c4e35] focus:ring-2 focus:ring-emerald-200/50 shadow-xs"
              />
            </div>

            {/* Type Filter Pills */}
            <div className="p-1 rounded-full bg-white border border-[#e2e7e2] flex items-center gap-1 text-xs shrink-0 shadow-xs">
              {[
                { id: 'all', label: 'All Artifacts' },
                { id: 'orm', label: 'ORM Models' },
                { id: 'schema', label: 'Schemas' },
                { id: 'route', label: 'Routes' },
              ].map((type) => (
                <button
                  key={type.id}
                  onClick={() => setSelectedType(type.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-full transition-all cursor-pointer ${
                    selectedType === type.id
                      ? 'bg-[#1c4e35] text-white shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-[#edf1ed]'
                  }`}
                >
                  {type.label}
                </button>
              ))}
            </div>
          </div>

          {/* Impact Matrix Table */}
          <div className="rounded-2xl bg-white border border-[#e2e7e2] shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-slate-600" />
                <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                  Downstream Component Manifest
                </h3>
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                {filtered.length} of {components.length} components shown
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50/70 text-slate-500 text-[10px] font-medium uppercase tracking-wider border-b border-gray-200">
                  <tr>
                    <th className="py-2.5 px-5">Component Identifier</th>
                    <th className="py-2.5 px-5">Architectural Layer</th>
                    <th className="py-2.5 px-5">File Location</th>
                    <th className="py-2.5 px-5">Dependency Binding</th>
                    <th className="py-2.5 px-5">Impact Severity</th>
                    <th className="py-2.5 px-5 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filtered.length > 0 ? (
                    filtered.map((item, idx) => (
                      <tr key={idx} className="hover:bg-gray-50/70 transition-colors">
                        <td className="py-3 px-5 font-mono font-semibold text-slate-900">
                          <div className="flex items-center gap-2">
                            {item.type === 'fastapi_route' ? (
                              <Globe className="w-3.5 h-3.5 text-amber-600" />
                            ) : item.type === 'pydantic_schema' ? (
                              <FileCode className="w-3.5 h-3.5 text-purple-600" />
                            ) : (
                              <Database className="w-3.5 h-3.5 text-emerald-600" />
                            )}
                            <span>{item.component}</span>
                          </div>
                        </td>
                        <td className="py-3 px-5">
                          <Badge
                            variant={
                              item.type === 'orm_model'
                                ? 'lime'
                                : item.type === 'pydantic_schema'
                                ? 'purple'
                                : 'warning'
                            }
                            size="xs"
                          >
                            {item.type === 'orm_model'
                              ? 'SQLAlchemy'
                              : item.type === 'pydantic_schema'
                              ? 'Pydantic'
                              : 'FastAPI'}
                          </Badge>
                        </td>
                        <td className="py-3 px-5 font-mono text-slate-500">
                          {item.file}:{item.line}
                        </td>
                        <td className="py-3 px-5 text-slate-600">
                          {item.relationship}
                        </td>
                        <td className="py-3 px-5">
                          <RiskBadge level={(item.severity?.toUpperCase() as 'HIGH') || 'HIGH'} />
                        </td>
                        <td className="py-3 px-5 text-right">
                          <button
                            onClick={() => navigate('/graph')}
                            className="text-xs font-medium text-slate-900 hover:text-emerald-700 transition-colors cursor-pointer inline-flex items-center gap-1"
                          >
                            <span>Trace</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="py-6 px-5 text-center text-slate-500 italic">
                        No components match the current filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
