import React, { useEffect, useState } from 'react';
import { Printer, ArrowRight } from 'lucide-react';
import { reportService } from '../services/reportService';
import { scannerService } from '../services/scannerService';
import type { DependencyItem, Report } from '../types';
import { Modal } from '../components/ui';
import { RiskBadge } from '../components/ui/RiskBadge';
import { Button } from '../components/ui/Button';

interface ExtendedReport extends Report {
  isLiveSession?: boolean;
  dependencies?: DependencyItem[];
  recommendedAction?: string;
}

export const Reports: React.FC = () => {
  const [reports, setReports] = useState<ExtendedReport[]>([]);
  const [selectedReport, setSelectedReport] = useState<ExtendedReport | null>(null);
  const [viewModalOpen, setViewModalOpen] = useState(false);

  useEffect(() => {
    reportService.getReports().then((data) => {
      const telemetry = scannerService.getActiveTelemetry();
      const dbConfig = scannerService.getActiveDbConfig();
      const list: ExtendedReport[] = data.map((r) => ({ ...r, isLiveSession: false }));

      if (telemetry?.unified && telemetry?.risk) {
        const liveReport: ExtendedReport = {
          id: 'LIVE-SESSION-001',
          projectName: dbConfig.database
            ? `Live Session (${dbConfig.database})`
            : 'Live AST Session',
          targetDatabase: dbConfig.database
            ? `PostgreSQL @ ${dbConfig.host}:${dbConfig.port}/${dbConfig.database}`
            : 'Static AST Workspace',
          proposedMigration: telemetry.sql,
          timestamp: telemetry.updatedAt || new Date().toISOString(),
          dependenciesCount: telemetry.unified.application_dependencies?.length ?? 0,
          riskLevel: telemetry.risk.riskLevel,
          planStepsCount: Math.max(
            2,
            (telemetry.unified.application_dependencies?.length ?? 0) + 2
          ),
          summary: telemetry.risk.recommendation,
          isLiveSession: true,
          dependencies: telemetry.unified.application_dependencies,
          recommendedAction: telemetry.risk.action,
        };
        list.unshift(liveReport);
      }

      setReports(list);
      if (list.length > 0) setSelectedReport(list[0]);
    });
  }, []);

  const handlePrint = () => {
    window.print();
  };

  const handleOpenView = (report: ExtendedReport) => {
    setSelectedReport(report);
    setViewModalOpen(true);
  };

  return (
    <div className="space-y-6">
      {/* Action Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-700">Audit Repository:</span>
          <span className="text-xs font-mono px-3 py-1 bg-white border border-[#e2e7e2] text-slate-900 rounded-full shadow-2xs font-semibold">
            {reports.length} Records Verified
          </span>
          <span className="text-[11px] text-slate-500 hidden sm:inline">
            SOC-2 Compliance Telemetry
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Printer className="w-3.5 h-3.5" />}
            onClick={handlePrint}
          >
            Export / Print
          </Button>
        </div>
      </div>

      {/* Reports List */}
      <div className="space-y-4">
        {reports.map((report) => (
          <div
            key={report.id}
            className="rounded-2xl bg-white border border-[#e2e7e2] p-5 sm:p-6 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-4 hover:border-emerald-300 transition-all"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="text-sm font-semibold text-slate-900">{report.projectName}</span>
                <span className="text-[11px] font-mono text-slate-500 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                  {report.id}
                </span>
                {report.isLiveSession ? (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                    Live Session Telemetry
                  </span>
                ) : (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-semibold">
                    Sample Demo Record
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <RiskBadge level={report.riskLevel} />
                <span className="text-[11px] font-mono text-slate-400">
                  {new Date(report.timestamp).toISOString().replace('T', ' ').slice(0, 16)} UTC
                </span>
              </div>
            </div>

            {/* Quick Summary Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">Database</span>
                <span className="font-semibold text-slate-800 mt-0.5 block">{report.targetDatabase}</span>
              </div>
              <div className="p-3 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">Target DDL</span>
                <span className="font-mono text-slate-900 font-semibold truncate block mt-0.5">
                  {report.proposedMigration}
                </span>
              </div>
              <div className="p-3 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">Lineage Depth</span>
                <span className="font-semibold text-slate-800 mt-0.5 block">{report.dependenciesCount} References</span>
              </div>
              <div className="p-3 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">Remediation</span>
                <span className="font-semibold text-slate-800 mt-0.5 block">{report.planStepsCount || 9} Phased Tasks</span>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              {report.summary}
            </p>

            <div className="pt-2 border-t border-gray-100 flex items-center justify-between">
              <span className="text-[11px] font-mono text-slate-400">
                Engine: DBscope AST v2.1
              </span>
              <button
                onClick={() => handleOpenView(report)}
                className="text-xs font-medium text-slate-900 hover:text-blue-600 inline-flex items-center gap-1.5 transition-colors cursor-pointer group"
              >
                <span>View Full Record</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Record Modal */}
      <Modal
        isOpen={viewModalOpen && !!selectedReport}
        onClose={() => setViewModalOpen(false)}
        title="Audit Record Detail"
        description={selectedReport ? `${selectedReport.id} • ${selectedReport.projectName}` : undefined}
        maxWidth="lg"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Printer className="w-3.5 h-3.5" />}
              onClick={handlePrint}
            >
              Print
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setViewModalOpen(false)}
            >
              Close
            </Button>
          </>
        }
      >
        {selectedReport && (
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-xl bg-gray-50 border border-gray-200/80 space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block font-mono">
                {selectedReport.isLiveSession ? 'Live Analysis Finding' : 'Sample Demo Finding'}
              </span>
              <p className="text-slate-800 leading-relaxed">
                DDL statement{' '}
                <code className="font-mono bg-white px-1.5 py-0.5 border border-gray-200 rounded text-slate-900">
                  {selectedReport.proposedMigration}
                </code>{' '}
                — {selectedReport.summary}
              </p>
            </div>

            <div className="space-y-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block font-mono">
                {selectedReport.dependencies?.length
                  ? `Extracted AST Lineage Chain (${selectedReport.dependencies.length})`
                  : 'Lineage Chain Summary'}
              </span>
              {selectedReport.dependencies && selectedReport.dependencies.length > 0 ? (
                <ul className="space-y-1.5 font-mono text-[11px] text-slate-700 pl-3 border-l-2 border-emerald-400">
                  {selectedReport.dependencies.map((dep, idx) => (
                    <li key={idx}>
                      • {dep.type}: <span className="font-semibold text-slate-900">{dep.name}</span> ({dep.file}
                      {dep.line ? `:${dep.line}` : ''})
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] text-slate-600 pl-3 border-l-2 border-slate-300">
                  {selectedReport.isLiveSession
                    ? 'Zero affected Python ORM, schema, or route consumers detected for this migration.'
                    : `Sample record referencing ${selectedReport.dependenciesCount} simulated dependencies against ${selectedReport.targetDatabase}.`}
                </p>
              )}
            </div>

            <div
              className={`p-3 rounded-xl border ${
                selectedReport.riskLevel === 'CRITICAL' || selectedReport.riskLevel === 'HIGH'
                  ? 'bg-rose-50 border-rose-200 text-rose-900'
                  : selectedReport.riskLevel === 'MEDIUM'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              <span className="font-semibold block">
                Policy Gate: {selectedReport.recommendedAction || selectedReport.riskLevel}
              </span>
              <p className="text-[11px] mt-0.5">{selectedReport.summary}</p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
