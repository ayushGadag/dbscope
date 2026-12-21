import React, { useState } from 'react';
import {
  Upload,
  FileArchive,
  CheckCircle2,
  RefreshCw,
  Trash2,
  GitBranch,
  Lock,
  ArrowRight,
  ShieldAlert,
  Scan,
  Database,
  Table as TableIcon,
  KeyRound,
  Link2,
  ListTree,
} from 'lucide-react';
import { scannerService } from '../services/scannerService';
import type { DatabaseConfig, SchemaMetadata } from '../types';
import { Input, Button, Badge } from '../components/ui';

export const ProjectScanner: React.FC = () => {
  // Source Method: 'zip' or 'github'
  const [sourceType, setSourceType] = useState<'zip' | 'github'>('zip');

  // ZIP Method State
  const [selectedFile, setSelectedFile] = useState<{ name: string; size: string } | null>(() => {
    return scannerService.getActiveSource();
  });
  const [zipStatus, setZipStatus] = useState<{ success: boolean; message: string } | null>(null);
  const [uploadingZip, setUploadingZip] = useState(false);

  // GitHub Method State
  const [githubUrl, setGithubUrl] = useState('https://github.com/Fab-0x/fastapi-demo');
  const [githubStatus, setGithubStatus] = useState<{ success: boolean; message: string } | null>(null);
  const [scanningGithub, setScanningGithub] = useState(false);

  // Database Config State
  const [dbConfig, setDbConfig] = useState<DatabaseConfig>(() => {
    return scannerService.getActiveDbConfig();
  });

  const updateDbConfig = (updates: Partial<DatabaseConfig>) => {
    const updated = { ...dbConfig, ...updates };
    setDbConfig(updated);
    scannerService.saveActiveDbConfig(updated);
  };

  // Action States
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionResult, setConnectionResult] = useState<{
    success: boolean;
    message: string;
    details: string;
  } | null>(null);

  const [scanningDatabase, setScanningDatabase] = useState(false);
  const [scanResult, setScanResult] = useState<{
    success: boolean;
    message: string;
    tablesCount?: number;
    columnsCount?: number;
  } | null>(null);
  const [schemaMetadata, setSchemaMetadata] = useState<SchemaMetadata | null>(() =>
    scannerService.getActiveSchemaMetadata()
  );

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setUploadingZip(true);
      setZipStatus(null);
      try {
        const res = await scannerService.validateRepositoryZip(file);
        if (res.success) {
          setSelectedFile({
            name: res.filename,
            size: res.size,
          });
          setZipStatus({
            success: true,
            message: res.message || `${res.filename} staged (${res.status}).`,
          });
        } else {
          setZipStatus({
            success: false,
            message: res.message || 'Failed to upload ZIP archive.',
          });
        }
      } catch {
        setZipStatus({
          success: false,
          message: 'Failed to upload and validate ZIP archive.',
        });
      } finally {
        setUploadingZip(false);
      }
    }
  };

  const handleRemoveFile = () => {
    scannerService.saveActiveSource(null);
    setSelectedFile(null);
    setZipStatus(null);
  };

  const handleUseGithub = async () => {
    if (!githubUrl.trim()) return;
    setScanningGithub(true);
    setGithubStatus({
      success: true,
      message: 'Connecting and introspecting GitHub repository AST trees...',
    });
    try {
      const res = await scannerService.validateGitHubUrl(githubUrl);
      if (res.success) {
        setGithubStatus({
          success: true,
          message: `Repository ${res.repoName} (${res.branch}) connected: ${res.message || res.status}`,
        });
      } else {
        setGithubStatus({
          success: false,
          message: res.message || res.status || 'Failed to connect to GitHub repository.',
        });
      }
    } catch {
      setGithubStatus({
        success: false,
        message: 'Failed to connect to GitHub repository.',
      });
    } finally {
      setScanningGithub(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    setConnectionResult(null);
    try {
      const res = await scannerService.testDatabaseConnection(dbConfig);
      setConnectionResult(res);
    } catch {
      setConnectionResult({
        success: false,
        message: 'Connection failed',
        details: `Could not connect to PostgreSQL instance at ${dbConfig.host}:${dbConfig.port}`,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleScanCatalog = async () => {
    setScanningDatabase(true);
    setScanResult(null);
    try {
      const res = await scannerService.scanDatabaseSchema(dbConfig);
      setScanResult(res);
      if (res.success && res.schemaData) {
        setSchemaMetadata(res.schemaData);
      }
    } catch {
      setScanResult({
        success: false,
        message: 'Schema introspection failed. Check database credentials.',
      });
    } finally {
      setScanningDatabase(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Step 1: Codebase Ingestion Card */}
        <div className="rounded-2xl bg-white border border-[#e2e7e2] p-6 sm:p-7 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-5">
          <div className="flex items-center justify-between border-b border-gray-100 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-full bg-slate-900 text-white text-xs font-mono font-bold flex items-center justify-center">
                1
              </span>
              <h2 className="text-sm font-semibold text-slate-900">
                Application Codebase Source
              </h2>
            </div>
            <span className="text-[11px] font-mono text-slate-400">Python / AST</span>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            Upload repository files or connect a GitHub repository to extract SQLAlchemy ORM models, Pydantic schemas, and FastAPI route handlers.
          </p>

          {/* Toggle Tab */}
          <div className="p-1 rounded-lg bg-gray-100 border border-gray-200/60 flex items-center gap-1 text-xs">
            <button
              type="button"
              onClick={() => setSourceType('zip')}
              className={`flex-1 py-1.5 px-3 rounded-md font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                sourceType === 'zip'
                  ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>ZIP Archive</span>
            </button>
            <button
              type="button"
              onClick={() => setSourceType('github')}
              className={`flex-1 py-1.5 px-3 rounded-md font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                sourceType === 'github'
                  ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>GitHub URL</span>
            </button>
          </div>

          {/* Option A: ZIP Upload */}
          {sourceType === 'zip' && (
            <div className="space-y-3">
              {selectedFile ? (
                <div className="p-3.5 border border-gray-200 bg-gray-50/50 rounded-xl flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
                      <FileArchive className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {selectedFile.name}
                      </p>
                      <span className="text-[11px] font-mono text-slate-400">
                        {selectedFile.size}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <label className="cursor-pointer flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-700 bg-white border border-gray-200 hover:bg-gray-50 shadow-2xs transition-colors">
                      <RefreshCw className={`w-3 h-3 text-slate-400 ${uploadingZip ? 'animate-spin' : ''}`} />
                      <span>{uploadingZip ? 'Uploading...' : 'Replace'}</span>
                      <input
                        type="file"
                        accept=".zip"
                        onChange={handleFileUpload}
                        disabled={uploadingZip}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleRemoveFile}
                      className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                      title="Remove file"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ) : (
                <label className="border border-dashed border-gray-300 hover:border-slate-500 bg-gray-50/50 hover:bg-gray-50 rounded-xl p-8 flex flex-col items-center justify-center cursor-pointer transition-all text-center">
                  <Upload className={`w-7 h-7 text-slate-400 mb-2 ${uploadingZip ? 'animate-bounce' : ''}`} />
                  <span className="text-xs font-semibold text-slate-700">
                    {uploadingZip ? 'Uploading & parsing archive...' : 'Click to upload repository ZIP'}
                  </span>
                  <span className="text-[11px] text-slate-400 mt-1">
                    Extracts models, schemas, and routes
                  </span>
                  <input
                    type="file"
                    accept=".zip"
                    onChange={handleFileUpload}
                    disabled={uploadingZip}
                    className="hidden"
                  />
                </label>
              )}

              {zipStatus && (
                <div
                  className={`p-3 rounded-lg flex items-center gap-2.5 text-xs border ${
                    zipStatus.success
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {zipStatus.success ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 shrink-0 text-rose-600" />
                  )}
                  <span className="font-mono text-[11px]">{zipStatus.message}</span>
                </div>
              )}
            </div>
          )}

          {/* Option B: GitHub */}
          {sourceType === 'github' && (
            <div className="space-y-3">
              <Input
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="https://github.com/organization/repository"
                mono
              />
              <Button
                variant="primary"
                size="sm"
                onClick={handleUseGithub}
                disabled={scanningGithub || !githubUrl.trim()}
                isLoading={scanningGithub}
                rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                className="w-full"
              >
                Connect Repository
              </Button>

              {githubStatus && (
                <div
                  className={`p-3 rounded-lg flex items-center gap-2.5 text-xs border ${
                    githubStatus.success
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {githubStatus.success ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 shrink-0 text-rose-600" />
                  )}
                  <span className="font-mono text-[11px]">{githubStatus.message}</span>
                </div>
              )}
            </div>
          )}

          {/* Architectural Frameworks Detected */}
          <div className="pt-2 border-t border-gray-100 space-y-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block font-mono">
              Detected Architectural Frameworks
            </span>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] text-slate-400 block">API Framework</span>
                <span className="text-xs font-semibold text-slate-800 mt-0.5 block">FastAPI</span>
              </div>
              <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] text-slate-400 block">ORM Layer</span>
                <span className="text-xs font-semibold text-slate-800 mt-0.5 block">SQLAlchemy</span>
              </div>
              <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200/80">
                <span className="text-[10px] text-slate-400 block">Schemas</span>
                <span className="text-xs font-semibold text-slate-800 mt-0.5 block">Pydantic</span>
              </div>
            </div>
          </div>
        </div>

        {/* Step 2: Database Connection Card */}
        <div className="rounded-2xl bg-white border border-[#e2e7e2] p-6 sm:p-7 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-full bg-slate-900 text-white text-xs font-mono font-bold flex items-center justify-center">
                2
              </span>
              <h2 className="text-sm font-semibold text-slate-900">
                PostgreSQL Catalog Connection
              </h2>
            </div>
            <span className="text-[11px] font-mono text-slate-400">Port: 5432</span>
          </div>

          <div className="p-3 rounded-lg bg-blue-50/60 border border-blue-200/80 flex items-center gap-2 text-xs text-blue-900">
            <Lock className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>
              Read-only catalog inspection for <code className="font-mono bg-white px-1 rounded border border-blue-200 text-blue-900">information_schema</code>. Credentials remain local.
            </span>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <Input
                  label="Host"
                  value={dbConfig.host}
                  onChange={(e) => updateDbConfig({ host: e.target.value })}
                  mono
                />
              </div>
              <div>
                <Input
                  label="Port"
                  type="number"
                  value={dbConfig.port}
                  onChange={(e) => updateDbConfig({ port: parseInt(e.target.value) || 5432 })}
                  mono
                />
              </div>
            </div>

            <Input
              label="Database Name"
              value={dbConfig.database}
              onChange={(e) => updateDbConfig({ database: e.target.value })}
              mono
            />

            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Username"
                value={dbConfig.username}
                onChange={(e) => updateDbConfig({ username: e.target.value })}
                mono
              />
              <Input
                label="Password"
                type="password"
                placeholder="••••••••"
                value={dbConfig.password}
                onChange={(e) => updateDbConfig({ password: e.target.value })}
                mono
              />
            </div>

            {/* Test Connection Result */}
            {connectionResult && (
              <div
                className={`p-3 rounded-lg text-xs flex items-start gap-2 border ${
                  connectionResult.success
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                {connectionResult.success ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <span className="font-semibold block">{connectionResult.message}</span>
                  <span className="text-[11px] opacity-80 font-mono block mt-0.5">
                    {connectionResult.details}
                  </span>
                </div>
              </div>
            )}

            {/* Scan Catalog Result */}
            {scanResult && (
              <div
                className={`p-3 rounded-lg text-xs flex items-start gap-2 border ${
                  scanResult.success
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                {scanResult.success ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <span className="font-semibold block">{scanResult.message}</span>
                  {scanResult.tablesCount !== undefined && (
                    <span className="text-[11px] opacity-90 font-mono block mt-0.5">
                      Introspected {scanResult.tablesCount} tables and {scanResult.columnsCount} columns.
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex items-center gap-3 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleTestConnection}
                disabled={testingConnection}
                isLoading={testingConnection}
                className="flex-1"
              >
                Test Connection
              </Button>

              <Button
                variant="primary"
                size="sm"
                onClick={handleScanCatalog}
                disabled={scanningDatabase}
                isLoading={scanningDatabase}
                leftIcon={<Scan className="w-3.5 h-3.5" />}
                className="flex-1"
              >
                Scan Catalog
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Live Inspected PostgreSQL Catalog Browser */}
      {schemaMetadata && (
        <div className="rounded-2xl bg-white border border-[#e2e7e2] p-6 sm:p-7 shadow-[0_4px_20px_-2px_rgba(18,33,25,0.04)] space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-4">
            <div className="flex items-center gap-2.5">
              <Database className="w-4 h-4 text-emerald-700" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Inspected PostgreSQL Catalog ({schemaMetadata.schema_name})
                </h3>
                <p className="text-xs text-slate-500">
                  {schemaMetadata.total_tables} tables · {schemaMetadata.total_columns} columns · Schemas:{' '}
                  <span className="font-mono">{schemaMetadata.schemas.join(', ')}</span>
                </p>
              </div>
            </div>
            <Badge variant="lime" size="xs">
              Live Catalog Metadata
            </Badge>
          </div>

          {schemaMetadata.tables.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 bg-gray-50 rounded-xl border border-gray-200/80">
              No tables discovered in schema <span className="font-mono font-semibold">{schemaMetadata.schema_name}</span>.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {schemaMetadata.tables.map((table) => (
                <div
                  key={table.name}
                  className="rounded-xl border border-gray-200/90 bg-[#fbfcfd] overflow-hidden flex flex-col"
                >
                  <div className="px-4 py-3 bg-gray-50 border-b border-gray-200/80 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <TableIcon className="w-4 h-4 text-slate-600" />
                      <span className="text-xs font-mono font-bold text-slate-900">
                        {schemaMetadata.schema_name}.{table.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-500">
                      <span>{table.columns.length} cols</span>
                      <span>·</span>
                      <span>{table.indexes?.length || 0} idx</span>
                    </div>
                  </div>

                  {/* Columns */}
                  <div className="p-4 space-y-3 text-xs">
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono">
                        Columns
                      </div>
                      <div className="divide-y divide-gray-100 rounded-lg border border-gray-200/80 bg-white">
                        {table.columns.map((col) => (
                          <div
                            key={col.name}
                            className="px-3 py-2 flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-semibold text-slate-900 truncate">
                                {col.name}
                              </span>
                              {col.is_primary_key && (
                                <span className="inline-flex items-center gap-1 text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                  <KeyRound className="w-2.5 h-2.5" />
                                  PK
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                              <span className="text-slate-600">{col.data_type}</span>
                              <span className={col.is_nullable ? 'text-slate-400' : 'text-rose-600 font-medium'}>
                                {col.is_nullable ? 'NULL' : 'NOT NULL'}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Foreign Keys */}
                    {table.foreign_keys && table.foreign_keys.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-1">
                          <Link2 className="w-3 h-3" />
                          <span>Foreign Keys</span>
                        </div>
                        <div className="space-y-1">
                          {table.foreign_keys.map((fk, idx) => (
                            <div
                              key={idx}
                              className="px-3 py-1.5 rounded-lg bg-white border border-gray-200/80 font-mono text-[11px] text-slate-700"
                            >
                              {fk.column} → {fk.foreign_table}.{fk.foreign_column}
                              {fk.constraint_name ? (
                                <span className="text-slate-400 ml-1.5">({fk.constraint_name})</span>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Indexes */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-1">
                        <ListTree className="w-3 h-3" />
                        <span>Indexes ({table.indexes?.length || 0})</span>
                      </div>
                      {table.indexes && table.indexes.length > 0 ? (
                        <div className="space-y-1">
                          {table.indexes.map((idx) => (
                            <div
                              key={idx.name}
                              className="px-3 py-1.5 rounded-lg bg-white border border-gray-200/80 font-mono text-[11px]"
                            >
                              <div className="font-semibold text-slate-900">{idx.name}</div>
                              <div className="text-[10px] text-slate-500 truncate" title={idx.definition}>
                                {idx.definition}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-400 italic">No indexes reported.</div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
