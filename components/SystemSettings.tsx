import ServiceHealth from './ServiceHealth';
import BackupPolicy from './BackupPolicy';
import { backupHealth } from '../lib/backup-health.js';

import React, { useEffect, useState, useRef } from 'react';
import { AppSettings, BackupSnapshot, MaintenanceJob } from '../types';
import { X, Save, Image as ImageIcon, Sparkles, Database, ShieldCheck, Link as LinkIcon, KeyRound, CheckCircle2, Loader2, Trash2, RefreshCw, Archive, RotateCcw, AlertTriangle } from 'lucide-react';
import { API_URL, apiFetch, apiJson } from '../lib/api';
import { APP_VERSION } from '../lib/version';

interface SystemSettingsProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSave: (settings: AppSettings) => void;
}

type AiSettingsStatus = {
  configured: boolean;
  maskedKey: string;
  source: 'database' | 'environment' | 'none';
};

type AiProviderId = 'deepseek' | 'minimax';

type AiSettingsResponse = {
  providers: Record<AiProviderId, AiSettingsStatus>;
};

const emptyAiStatus = (): AiSettingsStatus => ({
  configured: false,
  maskedKey: '',
  source: 'none'
});

const aiProviderOptions: Array<{
  id: AiProviderId;
  title: string;
  description: string;
  placeholder: string;
}> = [
  {
    id: 'deepseek',
    title: 'DeepSeek 官方 API',
    description: '用于现有 DeepSeek 模型，密钥仅在服务器加密保存。',
    placeholder: 'sk-...'
  },
  {
    id: 'minimax',
    title: 'MiniMax 官方 API',
    description: '使用中国区官方接口，并支持后续新增 MiniMax 模型。',
    placeholder: '输入 MiniMax API Key'
  }
];

const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
};

const backupKindLabel: Record<BackupSnapshot['kind'], string> = {
  daily: '每日',
  upgrade: '升级前',
  manual: '手动',
  'pre-restore': '恢复前'
};

const SystemSettings: React.FC<SystemSettingsProps> = ({ isOpen, onClose, settings, onSave }) => {
  const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
  const [isUploading, setIsUploading] = useState(false);
  const [activeSettingsTab, setActiveSettingsTab] = useState<'visual' | 'data' | 'ai'>('visual');
  const [aiStatuses, setAiStatuses] = useState<Record<AiProviderId, AiSettingsStatus>>({
    deepseek: emptyAiStatus(),
    minimax: emptyAiStatus()
  });
  const [aiApiKeys, setAiApiKeys] = useState<Record<AiProviderId, string>>({
    deepseek: '',
    minimax: ''
  });
  const [isLoadingAi, setIsLoadingAi] = useState(false);
  const [busyAiProvider, setBusyAiProvider] = useState<AiProviderId | null>(null);
  const [aiFeedback, setAiFeedback] = useState<Record<AiProviderId, string>>({
    deepseek: '',
    minimax: ''
  });
  const [backups, setBackups] = useState<BackupSnapshot[]>([]);
  const [maintenanceJobs, setMaintenanceJobs] = useState<MaintenanceJob[]>([]);
  const health = backupHealth(backups);
  const [catalogOffline, setCatalogOffline] = useState(false);
  const [isLoadingBackups, setIsLoadingBackups] = useState(false);
  const [maintenanceFeedback, setMaintenanceFeedback] = useState('');
  const [maintenanceOperation, setMaintenanceOperation] = useState<'backup' | 'restore' | null>(null);
  const [selectedBackup, setSelectedBackup] = useState<BackupSnapshot | null>(null);
  const [maintenancePassword, setMaintenancePassword] = useState('');
  const [restoreConfirmation, setRestoreConfirmation] = useState('');
  const [maintenanceAcknowledged, setMaintenanceAcknowledged] = useState(false);
  const [isSubmittingMaintenance, setIsSubmittingMaintenance] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadBackupCenter = async () => {
    const [catalog, jobs] = await Promise.all([
      apiJson<{ backups: BackupSnapshot[] }>(`${API_URL}/backup/catalog`),
      apiJson<{ jobs: MaintenanceJob[] }>(`${API_URL}/backup/jobs`)
    ]);
    setBackups(catalog.backups);
    setCatalogOffline(false);
    setMaintenanceJobs(jobs.jobs);
  };

  const loadAiSettings = async () => {
    const response = await apiJson<AiSettingsResponse>(
      `${API_URL}/ai/settings`
    );
    setAiStatuses(response.providers);
    return response.providers;
  };

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLocalSettings(settings);
    setAiApiKeys({ deepseek: '', minimax: '' });
    setAiFeedback({ deepseek: '', minimax: '' });
    setMaintenanceOperation(null);
    setSelectedBackup(null);
    setMaintenancePassword('');
    setRestoreConfirmation('');
    setMaintenanceAcknowledged(false);
    setMaintenanceFeedback('');
    setAiStatuses({
      deepseek: emptyAiStatus(),
      minimax: emptyAiStatus()
    });
    setIsLoadingAi(true);
    apiJson<AiSettingsResponse>(`${API_URL}/ai/settings`)
      .then(response => {
        if (active) setAiStatuses(response.providers);
      })
      .catch(() => {
        if (active) {
          setAiFeedback({
            deepseek: '无法读取 AI 配置，请检查服务器连接。',
            minimax: '无法读取 AI 配置，请检查服务器连接。'
          });
        }
      })
      .finally(() => {
        if (active) setIsLoadingAi(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, settings]);

  useEffect(() => {
    if (!isOpen || activeSettingsTab !== 'data') return;
    let active = true;
    setIsLoadingBackups(true);
    setMaintenanceFeedback('');
    loadBackupCenter()
      .catch(() => {
        if (active) { setCatalogOffline(true); setMaintenanceFeedback('无法读取服务器备份状态。'); }
      })
      .finally(() => {
        if (active) setIsLoadingBackups(false);
      });
    const timer = window.setInterval(() => {
      loadBackupCenter().catch(() => { if (active) setCatalogOffline(true); });
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isOpen, activeSettingsTab]);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setIsUploading(true);
      try {
        const formData = new FormData();
        formData.append('file', file);
        const uploadRes = await apiFetch(`${API_URL}/upload`, { method: 'POST', body: formData });
        if (!uploadRes.ok) throw new Error('Upload failed');
        const fileData = await uploadRes.json();
        setLocalSettings(prev => ({ ...prev, logoUrl: fileData.url }));
      } catch (error) {
        alert("图片上传失败");
      } finally {
        setIsUploading(false);
      }
    }
  };

  const handleSaveSettings = () => {
    onSave(localSettings);
    onClose();
  };

  const setProviderFeedback = (
    providerId: AiProviderId,
    message: string
  ) => {
    setAiFeedback(current => ({ ...current, [providerId]: message }));
  };

  const clearProviderInput = (providerId: AiProviderId) => {
    setAiApiKeys(current => ({ ...current, [providerId]: '' }));
  };

  const handleSaveAiKey = async (providerId: AiProviderId) => {
    const apiKey = aiApiKeys[providerId].trim();
    if (!apiKey) return;
    setBusyAiProvider(providerId);
    setProviderFeedback(providerId, '');
    try {
      const status = await apiJson<AiSettingsStatus>(
        `${API_URL}/ai/settings/${providerId}`,
        {
          method: 'PUT',
          json: { apiKey }
        }
      );
      setAiStatuses(current => ({ ...current, [providerId]: status }));
      clearProviderInput(providerId);
      setProviderFeedback(providerId, 'API 密钥已加密保存并立即生效。');
    } catch {
      setProviderFeedback(providerId, '保存失败，请确认密钥格式和服务器状态。');
    } finally {
      setBusyAiProvider(null);
    }
  };

  const handleClearAiKey = async (
    providerId: AiProviderId,
    providerTitle: string
  ) => {
    if (!window.confirm(`确定清除服务器中保存的 ${providerTitle} 密钥吗？`)) {
      return;
    }
    setBusyAiProvider(providerId);
    setProviderFeedback(providerId, '');
    try {
      const response = await apiFetch(`${API_URL}/ai/settings/${providerId}`, {
        method: 'DELETE'
      });
      if (!response.ok) throw new Error('Delete failed');
      const statuses = await loadAiSettings();
      clearProviderInput(providerId);
      const environmentFallback =
        statuses[providerId].source === 'environment';
      setProviderFeedback(
        providerId,
        environmentFallback
          ? '数据库密钥已清除，当前继续使用服务器环境变量中的密钥。'
          : 'API 密钥已清除。'
      );
    } catch {
      setProviderFeedback(providerId, '清除失败，请检查服务器连接。');
    } finally {
      setBusyAiProvider(null);
    }
  };

  const handleTestAiConnection = async (providerId: AiProviderId) => {
    setBusyAiProvider(providerId);
    setProviderFeedback(providerId, '');
    try {
      const apiKey = aiApiKeys[providerId].trim();
      await apiJson<{ ok: true }>(
        `${API_URL}/ai/settings/${providerId}/test`,
        {
          method: 'POST',
          json: apiKey ? { apiKey } : {}
        }
      );
      setProviderFeedback(providerId, '连接测试成功。');
    } catch {
      setProviderFeedback(
        providerId,
        '连接测试失败，请检查密钥、额度和网络状态。'
      );
    } finally {
      setBusyAiProvider(null);
    }
  };

  const closeMaintenanceModal = () => {
    setMaintenanceOperation(null);
    setSelectedBackup(null);
    setMaintenancePassword('');
    setRestoreConfirmation('');
    setMaintenanceAcknowledged(false);
  };

  const openManualBackup = () => {
    setMaintenanceFeedback('');
    setMaintenanceOperation('backup');
    setSelectedBackup(null);
  };

  const openRestore = (backup: BackupSnapshot) => {
    setMaintenanceFeedback('');
    setMaintenanceOperation('restore');
    setSelectedBackup(backup);
  };

  const handleMaintenanceSubmit = async () => {
    if (!maintenanceOperation || !maintenancePassword) return;
    setIsSubmittingMaintenance(true);
    setMaintenanceFeedback('');
    try {
      const payload = maintenanceOperation === 'backup'
        ? {
            operation: 'backup',
            currentPassword: maintenancePassword
          }
        : {
            operation: 'restore',
            backupId: selectedBackup?.id,
            confirmation: restoreConfirmation,
            maintenanceAcknowledged,
            currentPassword: maintenancePassword
          };
      await apiJson<{ job: MaintenanceJob }>(`${API_URL}/backup/jobs`, {
        method: 'POST',
        json: payload
      });
      setMaintenanceFeedback(
        maintenanceOperation === 'backup'
          ? '手动备份任务已提交。'
          : '恢复任务已提交，系统将进入维护流程。'
      );
      closeMaintenanceModal();
      await loadBackupCenter();
    } catch (error) {
      setMaintenanceFeedback(
        error instanceof Error ? error.message : '维护任务提交失败。'
      );
    } finally {
      setMaintenancePassword('');
      setIsSubmittingMaintenance(false);
    }
  };

  const hasActiveMaintenance = maintenanceJobs.some(
    job => job.state === 'pending' || job.state === 'running'
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm md:p-4">
      <div role="dialog" aria-label="系统设置" aria-modal="true" className="bg-white dark:bg-slate-800 w-full max-w-2xl md:rounded-3xl px-4 py-3 md:p-8 shadow-2xl animate-in zoom-in-95 flex flex-col h-[100dvh] md:h-auto md:max-h-[90vh] overflow-hidden transition-all">
        <div className="flex justify-between items-center mb-2 md:mb-8 border-b border-slate-100 dark:border-slate-700 pb-2 md:pb-5 shrink-0">
          <div className="flex items-center gap-3">
             <div className="p-2 bg-primary-50 dark:bg-primary-900/30 rounded-xl"><Sparkles className="w-6 h-6 text-primary-600" /></div>
	             <div>
	               <h3 className="text-xl font-black text-slate-800 dark:text-white uppercase tracking-tight">ERP 全局控制中心</h3>
	               <p className="mt-1 text-[10px] font-black uppercase tracking-widest text-slate-400">
	                 当前版本 v{APP_VERSION}
                     <span className="block text-xs break-all">构建批次 {(import.meta as ImportMeta & {env?:{VITE_IERP_BUILD?:string}}).env?.VITE_IERP_BUILD || '本地开发版'}</span>
	               </p>
	             </div>
          </div>
          <button aria-label="关闭设置" onClick={onClose} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors"><X className="w-6 h-6 text-slate-500" /></button>
        </div>

        <div className="flex gap-1 mb-3 md:mb-6 bg-slate-50 dark:bg-slate-900/50 p-1 rounded-2xl shrink-0 overflow-x-auto no-scrollbar">
            <button onClick={() => setActiveSettingsTab('visual')} className={`flex-1 py-2 px-1 md:px-4 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${activeSettingsTab === 'visual' ? 'bg-white dark:bg-slate-800 text-primary-600 shadow-sm' : 'text-slate-400'}`}>品牌视觉与域名</button>
            <button onClick={() => setActiveSettingsTab('data')} className={`flex-1 py-2 px-1 md:px-4 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${activeSettingsTab === 'data' ? 'bg-white dark:bg-slate-800 text-primary-600 shadow-sm' : 'text-slate-400'}`}>数据维护</button>
            <button onClick={() => setActiveSettingsTab('ai')} className={`flex-1 py-2 px-1 md:px-4 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${activeSettingsTab === 'ai' ? 'bg-white dark:bg-slate-800 text-primary-600 shadow-sm' : 'text-slate-400'}`}>AI 配置</button>
        </div>

        <div className="overflow-y-auto flex-1 md:pr-2 space-y-10 custom-scrollbar min-h-0">
          {activeSettingsTab === 'visual' && (
            <section className="animate-in fade-in slide-in-from-left-2 space-y-8">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div><label className="block text-[10px] font-black text-slate-500 uppercase mb-2 tracking-widest pl-1">系统主标题</label><input className="w-full border-2 border-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-white rounded-2xl px-5 py-3 outline-none focus:border-primary-500 transition-all font-black shadow-inner" value={localSettings.appName} onChange={(e) => setLocalSettings(prev => ({ ...prev, appName: e.target.value }))} /></div>
                    <div><label className="block text-[10px] font-black text-slate-500 uppercase mb-2 tracking-widest pl-1">版权声明文字</label><input className="w-full border-2 border-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-white rounded-2xl px-5 py-3 outline-none focus:border-primary-500 transition-all font-black shadow-inner" value={localSettings.poweredByText || ''} onChange={(e) => setLocalSettings(prev => ({ ...prev, poweredByText: e.target.value }))} /></div>
                </div>

                <div>
                    <label className="block text-[10px] font-black text-slate-500 uppercase mb-2 tracking-widest pl-1">ERP 部署域名 (用于消息外链)</label>
                    <div className="relative">
                        <LinkIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <input className="w-full border-2 border-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-white rounded-2xl pl-12 pr-5 py-3 outline-none focus:border-primary-500 font-bold shadow-inner" placeholder="https://erp.yourcompany.com" value={localSettings.erpBaseUrl || ''} onChange={(e) => setLocalSettings(prev => ({ ...prev, erpBaseUrl: e.target.value }))} />
                    </div>
                </div>

                <div className="pt-4">
                    <label className="block text-[10px] font-black text-slate-500 uppercase mb-4 tracking-widest pl-1">企业品牌标识 (Logo)</label>
                    <div className="flex flex-col md:flex-row items-center gap-10 bg-slate-50 dark:bg-slate-900/30 p-8 rounded-[2rem] border border-slate-100 dark:border-slate-700 shadow-inner">
                    <div onClick={() => !isUploading && fileInputRef.current?.click()} className="w-32 h-32 bg-white dark:bg-slate-800 border-2 border-dashed border-slate-200 dark:border-slate-600 rounded-[2.5rem] flex items-center justify-center cursor-pointer hover:border-primary-50 group overflow-hidden shadow-md">
                        {isUploading ? (<div className="w-10 h-10 border-2 border-primary-500 border-t-transparent rounded-full animate-spin"></div>) : localSettings.logoUrl ? (<img src={localSettings.logoUrl} className="w-full h-full object-contain p-4 transition-transform group-hover:scale-110" />) : (<div className="flex flex-col items-center gap-2 text-slate-400 group-hover:text-primary-500"><ImageIcon className="w-10 h-10" /><span className="text-[10px] font-black uppercase">上传图标</span></div>)}
                        <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
                    </div>
                    <div className="flex-1 w-full">
                        <label className="block text-[10px] font-black text-slate-400 uppercase mb-4 tracking-widest">图标呈现宽度</label>
                        <div className="flex items-center gap-6"><input type="range" min="20" max="120" value={localSettings.logoWidth} onChange={(e) => setLocalSettings(prev => ({ ...prev, logoWidth: Number(e.target.value) }))} className="flex-1 h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-primary-600" /><span className="text-sm font-mono font-black text-primary-600 w-16 text-right px-3 py-1 bg-primary-50 rounded-lg">{localSettings.logoWidth}px</span></div>
                    </div>
                    </div>
                </div>
            </section>
          )}

          {activeSettingsTab === 'data' && (
            <section className="animate-in fade-in slide-in-from-bottom-2 pb-6 space-y-6">
              <div className="rounded-2xl border border-orange-100 bg-orange-50 p-3 md:p-6 dark:border-orange-900/50 dark:bg-orange-950/20">
                <div className="flex items-start gap-4">
                  <div className="hidden md:block rounded-2xl border border-orange-200 bg-white p-3 shadow-sm dark:bg-slate-900">
                    <Database className="h-6 w-6 text-orange-600" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h5 className="font-black tracking-widest text-slate-800 dark:text-white">管理员备份与恢复中心</h5>
                    <p className="mt-1 text-xs font-medium leading-relaxed text-orange-700 dark:text-orange-400">
                      恢复数据前将暂停写入并校验回滚快照。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsLoadingBackups(true);
                      loadBackupCenter()
                        .catch(() => setMaintenanceFeedback('刷新失败，请检查服务器连接。'))
                        .finally(() => setIsLoadingBackups(false));
                    }}
                    disabled={isLoadingBackups}
                    className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-white hover:text-primary-600 disabled:opacity-50"
                    title="刷新"
                  >
                    <RefreshCw className={`h-5 w-5 ${isLoadingBackups ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              <BackupPolicy latest={health.latest}/>
              <ServiceHealth/>
              {!isLoadingBackups && <div role="status" className={`rounded-2xl border p-4 text-sm leading-7 ${catalogOffline || health.invalid>0 || !health.latest ? 'bg-red-50 text-red-900 border-red-200' : 'bg-emerald-50 text-emerald-900 border-emerald-200'}`}>
                <strong>{catalogOffline ? '备份状态刷新失败，以下为上次结果' : !health.latest ? '尚未发现有效常规备份' : '备份目录检查'}</strong>
                <p>最近有效目录　{health.latest ? new Date(health.latest).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai'}) : '未发现'}</p>
                <p>异常目录 {health.invalid} 个 · {health.drilled ? '有通过恢复演练的副本，详见下方标记' : '目录中未发现恢复演练标记'}</p>
                <p>目录检查不能代替文件校验和隔离恢复。手动和升级快照不计入调度。</p>
              </div>}
              {maintenanceFeedback && (
                <p className="rounded-2xl bg-slate-100 px-4 py-3 text-xs font-bold text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                  {maintenanceFeedback}
                </p>
              )}

              {maintenanceJobs.length > 0 && (
                <div className="space-y-3 rounded-[2rem] border-2 border-slate-100 bg-white p-5 dark:border-slate-700 dark:bg-slate-900/50">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">维护任务</p>
                  {maintenanceJobs.slice(0, 4).map(job => (
                    <div key={job.id} className="flex items-center gap-3 rounded-2xl bg-slate-50 px-4 py-3 dark:bg-slate-800">
                      {job.state === 'pending' || job.state === 'running'
                        ? <Loader2 className="h-5 w-5 animate-spin text-primary-500" />
                        : job.state === 'completed'
                          ? <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                          : <AlertTriangle className="h-5 w-5 text-red-500" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-black text-slate-700 dark:text-slate-100">
                          {job.operation === 'backup' ? '手动备份' : '数据恢复'} · {job.message}
                        </p>
                        <p className="mt-1 text-[10px] font-medium text-slate-400">
                          {new Date(job.updatedAt).toLocaleString()} · {job.phase}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-[2rem] border-2 border-emerald-100 bg-white p-5 dark:border-emerald-900/50 dark:bg-slate-900/50">
                <div className="mb-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <ShieldCheck className="h-7 w-7 text-emerald-500" />
                    <div>
                      <p className="text-sm font-black text-slate-700 dark:text-slate-100">500 GB 总上限</p>
                      <p className="text-[11px] font-medium text-slate-500">每天 2 次（06:30、18:30）；每日 6 份，升级 3 份，手动 3 份；恢复前快照锁定保留。</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={openManualBackup}
                    disabled={hasActiveMaintenance || isLoadingBackups}
                    className="flex shrink-0 items-center gap-2 rounded-2xl bg-primary-600 px-4 py-3 text-xs font-black text-white shadow-lg shadow-primary-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Archive className="h-4 w-4" />
                    手动备份
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">可用备份</p>
                  <span className="text-[10px] font-bold text-slate-400">{backups.length} 份</span>
                </div>
                {isLoadingBackups && backups.length === 0 ? (
                  <div className="flex justify-center py-10"><Loader2 className="h-7 w-7 animate-spin text-primary-500" /></div>
                ) : backups.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-xs font-bold text-slate-400 dark:border-slate-700">暂无可显示的服务器备份</p>
                ) : backups.map(backup => (
                  <div key={backup.id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/50">
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {backupKindLabel[backup.kind]}
                          </span>
                          {backup.restoreDrillVerified && <span className="text-[10px] font-black text-emerald-600">恢复演练已验证</span>}
                          {!backup.selectable && <span className="text-[10px] font-black text-red-500">不可恢复</span>}
                        </div>
                        <p className="mt-2 break-all font-mono text-xs font-black text-slate-700 dark:text-slate-100">{backup.id}</p>
                        <p className="mt-1 text-[10px] font-medium text-slate-400">
                          {backup.createdAt ? new Date(backup.createdAt).toLocaleString() : '时间未知'} · {formatBytes(backup.sizeBytes)} · {backup.uploadFileCount} 个附件
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openRestore(backup)}
                        disabled={!backup.selectable || hasActiveMaintenance}
                        className="flex items-center justify-center gap-2 rounded-xl border-2 border-orange-100 px-4 py-2 text-xs font-black text-orange-600 transition-colors hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-orange-900/60 dark:hover:bg-orange-950/30"
                      >
                        <RotateCcw className="h-4 w-4" />
                        恢复此备份
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {activeSettingsTab === 'ai' && (
            <section className="animate-in fade-in slide-in-from-bottom-2 pb-6 space-y-6">
              <div className="rounded-[2rem] border-2 border-primary-100 bg-primary-50/70 p-6 dark:border-primary-900/60 dark:bg-primary-950/20">
                <div className="flex items-start gap-4">
                  <div className="rounded-2xl border border-primary-100 bg-white p-3 shadow-sm dark:border-primary-800 dark:bg-slate-900">
                    <KeyRound className="h-6 w-6 text-primary-600" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h5 className="font-black tracking-widest text-slate-800 dark:text-white">统一 AI 供应商配置</h5>
                    <p className="mt-1 text-xs font-medium leading-relaxed text-slate-500 dark:text-slate-400">
                      DeepSeek 与 MiniMax 密钥独立加密保存。页面不会再次显示完整密钥，模型会自动使用所属供应商。
                    </p>
                  </div>
                </div>
              </div>

              {aiProviderOptions.map(provider => {
                const providerId = provider.id;
                const status = aiStatuses[providerId];
                const isBusy = busyAiProvider === providerId;
                return (
                  <div key={providerId} className="rounded-[2rem] border-2 border-slate-100 bg-white p-6 dark:border-slate-700 dark:bg-slate-900/50">
                    <div className="mb-5 flex items-start justify-between gap-4">
                      <div>
                        <h5 className="font-black tracking-widest text-slate-800 dark:text-white">{provider.title}</h5>
                        <p className="mt-1 text-xs font-medium text-slate-500 dark:text-slate-400">{provider.description}</p>
                        <div className="mt-3 flex items-center gap-2">
                          {isLoadingAi ? (
                            <Loader2 className="h-5 w-5 animate-spin text-primary-500" />
                          ) : status.configured ? (
                            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                          ) : (
                            <KeyRound className="h-5 w-5 text-orange-500" />
                          )}
                          <span className={`text-sm font-black ${status.configured ? 'text-emerald-600 dark:text-emerald-400' : 'text-orange-600 dark:text-orange-400'}`}>
                            {isLoadingAi
                              ? '正在读取'
                              : status.configured
                                ? status.source === 'environment'
                                  ? '已由环境变量配置'
                                  : '已配置'
                                : '未配置'}
                          </span>
                        </div>
                      </div>
                      {status.maskedKey && (
                        <div className="rounded-xl bg-slate-100 px-4 py-2 font-mono text-xs font-black text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {status.maskedKey}
                        </div>
                      )}
                    </div>

                    <label className="mb-2 block pl-1 text-[10px] font-black uppercase tracking-widest text-slate-500">
                      {status.configured ? '输入新密钥以替换' : `${provider.title} 密钥`}
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={aiApiKeys[providerId]}
                      onChange={event => setAiApiKeys(current => ({
                        ...current,
                        [providerId]: event.target.value
                      }))}
                      placeholder={provider.placeholder}
                      className="w-full rounded-2xl border-2 border-slate-100 bg-white px-5 py-3 font-mono font-bold text-slate-900 outline-none shadow-inner transition-all focus:border-primary-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                    <p className="mt-2 text-[11px] font-medium text-slate-400">
                      可先测试输入中的新密钥；留空测试时使用服务器当前已保存的密钥。
                    </p>

                    {aiFeedback[providerId] && (
                      <p className="mt-4 rounded-xl bg-slate-50 px-4 py-3 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {aiFeedback[providerId]}
                      </p>
                    )}

                    <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end">
                      {status.source === 'database' && (
                        <button
                          type="button"
                          onClick={() => handleClearAiKey(providerId, provider.title)}
                          disabled={isBusy}
                          className="flex items-center justify-center gap-2 rounded-2xl border-2 border-red-100 px-5 py-3 text-xs font-black text-red-600 transition-all hover:border-red-300 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-900/60 dark:hover:bg-red-950/30"
                        >
                          <Trash2 className="h-4 w-4" />
                          清除服务器密钥
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleTestAiConnection(providerId)}
                        disabled={isBusy || (!status.configured && !aiApiKeys[providerId].trim())}
                        className="flex items-center justify-center gap-2 rounded-2xl border-2 border-primary-100 px-5 py-3 text-xs font-black text-primary-600 transition-all hover:border-primary-300 hover:bg-primary-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-primary-900/60 dark:hover:bg-primary-950/30"
                      >
                        {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                        测试连接
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveAiKey(providerId)}
                        disabled={isBusy || !aiApiKeys[providerId].trim()}
                        className="flex items-center justify-center gap-2 rounded-2xl bg-primary-600 px-7 py-3 text-xs font-black text-white shadow-xl shadow-primary-500/20 transition-all hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                        保存并立即生效
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          )}
        </div>

        {maintenanceOperation && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
            <div className="w-full max-w-lg rounded-[2rem] bg-white p-6 shadow-2xl dark:bg-slate-800">
              <div className="mb-5 flex items-start justify-between gap-4">
                <div>
                  <h4 className="text-lg font-black text-slate-800 dark:text-white">
                    {maintenanceOperation === 'backup' ? '创建手动备份' : '确认恢复备份'}
                  </h4>
                  <p className="mt-1 text-xs font-medium leading-relaxed text-slate-500">
                    {maintenanceOperation === 'backup'
                      ? '任务将在群晖后台执行，不会下载备份文件到浏览器。'
                      : '恢复期间系统会进入维护状态。失败时自动使用恢复前快照回滚。'}
                  </p>
                </div>
                <button type="button" onClick={closeMaintenanceModal} className="rounded-full p-2 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700">
                  <X className="h-5 w-5" />
                </button>
              </div>

              {maintenanceOperation === 'restore' && selectedBackup && (
                <div className="mb-5 space-y-4">
                  <div className="rounded-2xl border border-orange-200 bg-orange-50 p-4 dark:border-orange-900/60 dark:bg-orange-950/20">
                    <p className="text-[10px] font-black uppercase tracking-widest text-orange-500">目标备份</p>
                    <p className="mt-2 break-all font-mono text-xs font-black text-orange-800 dark:text-orange-300">{selectedBackup.id}</p>
                  </div>
                  <div>
                    <label className="mb-2 block text-[10px] font-black uppercase tracking-widest text-slate-500">
                      完整输入备份编号
                    </label>
                    <input
                      value={restoreConfirmation}
                      onChange={event => setRestoreConfirmation(event.target.value)}
                      autoComplete="off"
                      className="w-full rounded-2xl border-2 border-slate-100 px-4 py-3 font-mono text-xs font-bold outline-none focus:border-orange-400 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-slate-50 p-4 dark:bg-slate-900">
                    <input
                      type="checkbox"
                      checked={maintenanceAcknowledged}
                      onChange={event => setMaintenanceAcknowledged(event.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-orange-600"
                    />
                    <span className="text-xs font-bold leading-relaxed text-slate-600 dark:text-slate-300">
                      我确认系统会短暂停机，恢复完成前所有用户无法继续操作。
                    </span>
                  </label>
                </div>
              )}

              <label className="mb-2 block text-[10px] font-black uppercase tracking-widest text-slate-500">
                当前管理员密码
              </label>
              <input
                type="password"
                autoComplete="current-password"
                value={maintenancePassword}
                onChange={event => setMaintenancePassword(event.target.value)}
                className="w-full rounded-2xl border-2 border-slate-100 px-4 py-3 font-bold outline-none focus:border-primary-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />

              <div className="mt-6 flex justify-end gap-3">
                <button type="button" onClick={closeMaintenanceModal} className="rounded-2xl px-5 py-3 text-xs font-black text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700">
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleMaintenanceSubmit}
                  disabled={
                    isSubmittingMaintenance ||
                    !maintenancePassword ||
                    (maintenanceOperation === 'restore' &&
                      (!selectedBackup ||
                        restoreConfirmation !== selectedBackup.id ||
                        !maintenanceAcknowledged))
                  }
                  className={`flex items-center gap-2 rounded-2xl px-6 py-3 text-xs font-black text-white disabled:cursor-not-allowed disabled:opacity-50 ${maintenanceOperation === 'restore' ? 'bg-orange-600 hover:bg-orange-700' : 'bg-primary-600 hover:bg-primary-700'}`}
                >
                  {isSubmittingMaintenance && <Loader2 className="h-4 w-4 animate-spin" />}
                  {maintenanceOperation === 'backup' ? '提交备份任务' : '确认停机并恢复'}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-4 mt-2 pt-2 md:mt-8 md:pt-6 border-t border-slate-100 dark:border-slate-700 shrink-0">
          <button onClick={onClose} className="whitespace-nowrap px-3 md:px-8 py-3 text-slate-400 font-black uppercase tracking-widest text-xs hover:text-slate-600 transition-colors">{activeSettingsTab === 'visual' ? '取消' : '关闭'}</button>
          {activeSettingsTab === 'visual' && (
            <button onClick={handleSaveSettings} className="px-3 md:px-12 py-3 bg-primary-600 text-white hover:bg-primary-700 rounded-2xl text-xs font-black shadow-2xl shadow-primary-500/30 flex items-center gap-3 transition-all active:scale-95 uppercase tracking-widest"><Save className="w-5 h-5" /> 应用全局修改</button>
          )}
        </div>
      </div>
    </div>
  );
};

export default SystemSettings;
