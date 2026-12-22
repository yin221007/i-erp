import ReceiptLedger from './ReceiptLedger';
import { getArchiveUrl } from '../lib/archive-url';

import React, { useEffect, useState, useMemo, useRef } from 'react';
import { PaymentRecord, Project, User, Client, ArchiveItem, ArchiveCategory } from '../types';
import { Search, Plus, Edit2, Trash2, Save, X, Calculator, AlertTriangle, ShieldCheck, Download, Upload, JapaneseYen, Wallet, FileCheck } from 'lucide-react';
import { getPaymentArchives, isInvoiceArchive, resolvePaymentProject } from '../lib/payment-archives.js';
import { API_URL } from '../lib/api';

const PdfPreview = React.lazy(() => import('./PdfPreview'));
const ArchiveOfficePreview = React.lazy(() => import('./ArchiveOfficePreview'));
const textOrEmpty = (value: unknown) => typeof value === 'string' ? value : '';

const archiveCategories: Record<ArchiveCategory, string> = {
  Audit: '审定单',
  Settlement: '结算单',
  Contract: '合同',
  Invoice: '发票',
  AuditMaterial: '审计资料',
  Acceptance: '验收资料',
  SignOff: '设备签收',
  ContactForm: '联系单 / 变更',
  Inspection: '报验资料',
  List: '设备清单',
  Drawing: '设计图纸',
  WinningNotice: '中标通知书',
  Training: '培训记录',
  Media: '工程影像',
  Other: '其他资料'
};

const getArchiveCategory = (archive: ArchiveItem): ArchiveCategory => {
  if (archive.category !== 'Other' && Object.prototype.hasOwnProperty.call(archiveCategories, archive.category)) return archive.category;
  if (/审定|审结/.test(archive.title)) return 'Audit';
  if (/结算|决算/.test(archive.title)) return 'Settlement';
  if (/合同|协议/.test(archive.title)) return 'Contract';
  return isInvoiceArchive(archive) ? 'Invoice' : 'Other';
};

interface PaymentDashboardProps {
  payments: PaymentRecord[];
  projects: Project[];
  users: User[];
  clients: Client[];
  archives: ArchiveItem[];
  onAddPayment: (payment: PaymentRecord) => Promise<boolean>;
  onReceipt:(id:string,input:object)=>Promise<void>;
  onUpdatePayment: (payment: PaymentRecord) => Promise<boolean>;
  onDeletePayment: (id: string) => void;
  currentUser: User;
  focusTarget?: { paymentId?: string; projectId?: string } | null;
}

const PaymentDashboard: React.FC<PaymentDashboardProps> = ({ 
  payments, 
  projects, 
  users, 
  clients, 
  archives,
  onAddPayment, 
  onUpdatePayment,onReceipt,
  onDeletePayment, 
  currentUser,
  focusTarget
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PaymentRecord | null>(null);
  const [selectedId,setSelectedId] = useState<string>();
  const selectedPayment=payments.find(p=>p.id===selectedId);
  const setSelectedPayment=(payment:PaymentRecord|null)=>setSelectedId(payment?.id);
  const [isSavingPayment, setIsSavingPayment] = useState(false);
  const [previewItem, setPreviewItem] = useState<ArchiveItem | null>(null);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectArchivesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusTarget) return;
    const focusedPayment = focusTarget.paymentId ? payments.find(payment => payment.id === focusTarget.paymentId) : null;
    const focusedProject = focusTarget.projectId ? projects.find(project => project.id === focusTarget.projectId) : null;
    const keyword = focusedPayment?.projectName || focusedProject?.name || '';
    if (keyword) setSearchTerm(keyword);
    if (focusedPayment) setSelectedId(focusedPayment.id);
  }, [focusTarget]);

  // Form State
  const [formData, setFormData] = useState({
    projectId: '',
    projectName: '',
    managerName: '',
    clientContactName: '',
    contractAmount: '',
    variationAmount: '',
    submissionAmount: '',
    auditedAmount: '',
    paymentTerms: '',
    receivedAmount: '',
    finalPaymentDueDate: '',
    invoicedAmount: '',
    warrantyPeriod: ''
  });

  const filteredPayments = payments.filter(payment =>
    [payment.projectName, payment.managerName].some(value =>
      typeof value === 'string' && value.toLowerCase().includes(searchTerm.toLowerCase()))
  );

  const canAdd = currentUser.role === 'Admin' || currentUser.isDefaultAdmin === true ||
    (currentUser.permission === 'ReadWrite' && ['财务部', '工程部', '销售部', '总经办'].includes(currentUser.department));

  const canDelete = currentUser.role === 'Admin';
  const canEditPayment = (item: PaymentRecord) => item.canEdit ?? (canAdd &&
    (canDelete || currentUser.isDefaultAdmin || item.managerName === currentUser.nickname || item.creatorId === currentUser.id));

  const formatCurrency = (amount: number) => {
    if (isNaN(amount)) return '¥0.00';
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(amount);
  };

  const getPaymentProject = (payment: PaymentRecord) =>
    resolvePaymentProject(payment, projects);

  const paymentArchives = useMemo(() => new Map(payments.map(payment => [
    payment.id, getPaymentArchives(payment, projects, archives)
  ])), [payments, projects, archives]);

  const getInvoiceArchives = (payment: PaymentRecord) =>
    (paymentArchives.get(payment.id) || []).filter(archive => getArchiveCategory(archive) === 'Invoice');

  const openInvoicePreview = (payment: PaymentRecord) => {
    const archive = getInvoiceArchives(payment)[0];
    if (!archive) {
      alert('未找到该工程关联的财务发票档案。请确认工程档案中的资料类别为“财务发票”，并已关联到同一个工程项目。');
      return;
    }
    setPreviewItem(archive);
  };

  const calculateRemaining = (payment: PaymentRecord) => {
    const received = payment.receivedAmount || 0;
    if (payment.auditedAmount > 0) {
        return payment.auditedAmount - received;
    }
    const base = payment.contractAmount || 0;
    const variation = payment.variationAmount || 0;
    return (base + variation) - received;
  };

  const calculateProgress = (payment: PaymentRecord) => {
    const total = payment.auditedAmount > 0 ? payment.auditedAmount : (payment.contractAmount + payment.variationAmount);
    if (total <= 0) return 0;
    return Math.min(Math.round((payment.receivedAmount / total) * 100), 100);
  };

  const getPaymentGroup = (payment: PaymentRecord) => {
    const remaining = calculateRemaining(payment);
    const progress = calculateProgress(payment);
    if (remaining <= 0 && progress >= 100) return { key: 'paid', label: '已100%回款', rank: 3 };
    if (!payment.finalPaymentDueDate) return { key: 'planned', label: '计划中', rank: 2 };
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(payment.finalPaymentDueDate);
    due.setHours(0, 0, 0, 0);
    const diffDays = Math.ceil((due.getTime() - today.getTime()) / 86400000);
    if (diffDays < 0) return { key: 'overdue', label: '已逾期', rank: 0 };
    if (diffDays <= 15) return { key: 'due-soon', label: '15天内到期', rank: 1 };
    return { key: 'planned', label: '计划中', rank: 2 };
  };

  const sortedPayments = useMemo(() => (
    filteredPayments
      .map((payment, index) => ({ payment, index, group: getPaymentGroup(payment) }))
      .sort((a, b) => {
        if (a.group.rank !== b.group.rank) return a.group.rank - b.group.rank;
        const aTime = a.payment.finalPaymentDueDate ? new Date(a.payment.finalPaymentDueDate).getTime() : Number.MAX_SAFE_INTEGER;
        const bTime = b.payment.finalPaymentDueDate ? new Date(b.payment.finalPaymentDueDate).getTime() : Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        return a.index - b.index;
      })
      .map(({ payment }) => payment)
  ), [filteredPayments]);

  const groupedPayments = useMemo(() => {
    const groups: { key: string; label: string; items: PaymentRecord[] }[] = [];
    sortedPayments.forEach(payment => {
      const group = getPaymentGroup(payment);
      const existing = groups.find(item => item.key === group.key);
      if (existing) existing.items.push(payment);
      else groups.push({ key: group.key, label: group.label, items: [payment] });
    });
    return groups;
  }, [sortedPayments]);

  const handleOpenAdd = () => {
    setEditingItem(null);
    setFormData({
      projectId: '',
      projectName: '',
      managerName: '',
      clientContactName: '',
      contractAmount: '',
      variationAmount: '',
      submissionAmount: '',
      auditedAmount: '',
      paymentTerms: '',
      receivedAmount: '',
      finalPaymentDueDate: '',
      invoicedAmount: '',
      warrantyPeriod: ''
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (item: PaymentRecord) => {
    setEditingItem(item);
    setFormData({
        projectId: item.projectId || '',
        projectName: textOrEmpty(item.projectName),
        managerName: textOrEmpty(item.managerName),
        clientContactName: textOrEmpty(item.clientContactName),
        contractAmount: String(item.contractAmount ?? ''),
        variationAmount: String(item.variationAmount ?? ''),
        submissionAmount: String(item.submissionAmount ?? ''),
        auditedAmount: String(item.auditedAmount ?? ''),
        paymentTerms: textOrEmpty(item.paymentTerms),
        receivedAmount: String(item.receivedAmount ?? ''),
        finalPaymentDueDate: textOrEmpty(item.finalPaymentDueDate),
        invoicedAmount: String(item.invoicedAmount ?? ''),
        warrantyPeriod: textOrEmpty(item.warrantyPeriod)
    });
    setIsModalOpen(true);
  };

  const handleProjectChange = (projectId: string) => {
    const project = projects.find(p => p.id === projectId);
    if (project) {
      setFormData(prev => ({
        ...prev,
        projectId: project.id,
        projectName: project.name,
        managerName: project.manager,
      }));
    } else {
        setFormData(prev => ({...prev, projectId: ''}));
    }
  };

  const handleSave = async () => {
    if (isSavingPayment) return;
    if (!formData.projectName.trim()) {
        alert("请输入或选择工程名称");
        return;
    }

    const record: PaymentRecord = {
        id: editingItem ? editingItem.id : Math.random().toString(36).substr(2, 9),
        revision: editingItem?.revision,
        projectId: formData.projectId,
        projectName: formData.projectName || '',
        managerName: formData.managerName || '',
        clientContactName: formData.clientContactName || '',
        contractAmount: parseFloat(formData.contractAmount) || 0,
        variationAmount: parseFloat(formData.variationAmount) || 0,
        submissionAmount: parseFloat(formData.submissionAmount) || 0,
        auditedAmount: parseFloat(formData.auditedAmount) || 0,
        paymentTerms: formData.paymentTerms || '',
        receivedAmount: parseFloat(formData.receivedAmount) || 0,
        finalPaymentDueDate: formData.finalPaymentDueDate || '',
        invoicedAmount: parseFloat(formData.invoicedAmount) || 0,
        warrantyPeriod: formData.warrantyPeriod || '',
        creatorId: editingItem ? editingItem.creatorId : currentUser.id,
        createdAt: editingItem ? editingItem.createdAt : new Date().toISOString()
    };

    setIsSavingPayment(true);
    try {
      const saved = await (editingItem ? onUpdatePayment(record) : onAddPayment(record));
      if (saved) setIsModalOpen(false);
    } finally {
      setIsSavingPayment(false);
    }
  };

  const handleRemove = (item: PaymentRecord) => {
      onDeletePayment(item.id);
  };

  const handleDownload = () => {
    const headers = ['工程名称', '负责人', '客户对接', '合同价格', '增减项', '送审价', '审定价', '支付条款', '已回款', '剩余款', '开票额', '质保期', '尾款到期日'];
    const csvContent = [
      headers.join(','),
      ...filteredPayments.map(item => {
        const remaining = calculateRemaining(item);
        return [
          `"${item.projectName.replace(/"/g, '""')}"`,
          `"${item.managerName.replace(/"/g, '""')}"`,
          `"${item.clientContactName.replace(/"/g, '""')}"`,
          item.contractAmount || 0,
          item.variationAmount || 0,
          item.submissionAmount || 0,
          item.auditedAmount || 0,
          `"${item.paymentTerms.replace(/"/g, '""')}"`,
          item.receivedAmount || 0,
          remaining,
          item.invoicedAmount || 0,
          `"${item.warrantyPeriod || ''}"`,
          item.finalPaymentDueDate || ''
        ].join(',');
      })
    ].join('\n');

    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `工程回款台账_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const normalizeDate = (rawDate: string) => {
      if (!rawDate) return '';
      const normalized = rawDate.replace(/[\/\.]/g, '-').trim();
      const parts = normalized.split('-');
      if (parts.length === 3) {
          if (parts[0].length === 4) {
              const m = parts[1].padStart(2, '0');
              const d = parts[2].padStart(2, '0');
              return `${parts[0]}-${m}-${d}`;
          }
          if (parts[2].length === 4) {
              const m = parts[1].padStart(2, '0');
              const d = parts[0].padStart(2, '0');
              return `${parts[2]}-${m}-${d}`;
          }
      }
      return ''; 
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onerror = () => {
          alert('读取 CSV 失败，请重新选择文件。');
          if (fileInputRef.current) fileInputRef.current.value = '';
      };
      reader.onload = async (evt) => {
          const text = evt.target?.result as string;
          try {
              const lines = text.split(/\r\n|\n/);
              let successCount = 0;
              const failedRows: number[] = [];
              const parseMoney = (val?: string) => {
                  if (!val) return 0;
                  const clean = val.replace(/["¥$￥,]/g, '').trim();
                  return Number(clean);
              };
              for (let i = 1; i < lines.length; i++) {
                  const line = lines[i].trim();
                  if (!line) continue;
                  const parts = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/);
                  if (parts.length > 0 && parts[0]) {
                      const projectName = parts[0].replace(/^"|"$/g, '').trim();
                      if(!projectName) continue;
                      const managerName = parts[1]?.replace(/^"|"$/g, '').trim() || '';
                      const clientContactName = parts[2]?.replace(/^"|"$/g, '').trim() || '';
                      const contractAmount = parseMoney(parts[3]);
                      const variationAmount = parseMoney(parts[4]);
                      const submissionAmount = parseMoney(parts[5]);
                      const auditedAmount = parseMoney(parts[6]);
                      const paymentTerms = parts[7]?.replace(/^"|"$/g, '').trim() || '';
                      const receivedAmount = parseMoney(parts[8]);
                      const invoicedAmount = parseMoney(parts[10]);
                      const warrantyPeriod = parts[11]?.replace(/^"|"$/g, '').trim() || '';
                      const rawDueDate = parts[12]?.replace(/^"|"$/g, '').trim() || '';
                      const finalPaymentDueDate = normalizeDate(rawDueDate);
                      const matchingProjects = projects.filter(p => p.name === projectName);
                      const amounts = [contractAmount, variationAmount, submissionAmount, auditedAmount, receivedAmount, invoicedAmount];
                      if (!amounts.every(Number.isFinite) || (rawDueDate && !finalPaymentDueDate) || matchingProjects.length > 1) {
                          failedRows.push(i + 1);
                          continue;
                      }
                      const [existingProject] = matchingProjects;
                      const record: PaymentRecord = { 
                          id: Math.random().toString(36).substr(2, 9), 
                          projectId: existingProject ? existingProject.id : '', 
                          projectName, managerName, clientContactName, 
                          contractAmount, variationAmount, submissionAmount, 
                          auditedAmount, paymentTerms, receivedAmount, 
                          invoicedAmount, warrantyPeriod, finalPaymentDueDate, 
                          creatorId: currentUser.id,
                          createdAt: new Date().toISOString()
                      };
                      if (await onAddPayment(record)) successCount++;
                      else failedRows.push(i + 1);
                  }
              }
              const failures = failedRows.length
                  ? `，${failedRows.length} 条未导入（行号 ${failedRows.slice(0, 20).join('、')}${failedRows.length > 20 ? '等' : ''}）`
                  : '';
              alert(`已导入 ${successCount} 条${failures}。`);
          } catch { alert('导入中断，请核对已保存的记录后重试。'); }
          finally { if (fileInputRef.current) fileInputRef.current.value = ''; }
      };
      reader.readAsText(file);
  };

  const getAvailableContacts = () => {
     const selectedProj = projects.find(p => p.id === formData.projectId);
     if (selectedProj) {
         const client = clients.find(c => c.companyName === selectedProj.clientName);
         return client ? client.contacts : [];
     }
     return [];
  };

  return (
    <div className="max-w-[100rem] mx-auto transition-all pb-12">
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center mb-10 gap-6">
        <div>
           <div className="flex items-center gap-3 mb-2">
              <div className="p-2.5 bg-primary-600 rounded-2xl shadow-xl shadow-primary-500/20">
                <Calculator className="w-6 h-6 text-white" />
              </div>
              <h2 className="text-3xl font-black text-slate-900 dark:text-white transition-colors tracking-tight">工程回款台账</h2>
           </div>
           <p className="text-slate-500 dark:text-slate-400 font-bold ml-12">按工程查看合同额、已回款、尾款和到期风险，满额回款项目高亮显示</p>
        </div>
        
        <div className="erp-tools flex flex-wrap items-center gap-3 w-full lg:w-auto">
           <div className="relative flex-1 md:w-80">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 w-5 h-5" />
                <input 
                  type="text" 
                  placeholder="搜索项目、经理、客户..." 
                  className="w-full pl-12 pr-4 py-3.5 rounded-[1.5rem] border-2 border-slate-100 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-4 focus:ring-primary-500/10 focus:border-primary-500 transition-all font-black text-sm shadow-sm"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
            </div>
            
            <div className="flex gap-2">
                {canAdd && (
                    <button 
                        onClick={() => fileInputRef.current?.click()}
                        className="bg-white dark:bg-slate-800 text-slate-500 border-2 border-slate-100 dark:border-slate-700 p-3.5 rounded-2xl hover:bg-primary-50 hover:border-primary-500 transition-all shadow-sm active:scale-95"
                        title="批量导入"
                    >
                        <Upload className="w-5 h-5" />
                    </button>
                )}
                <button 
                    onClick={handleDownload}
                    className="bg-white dark:bg-slate-800 text-slate-500 border-2 border-slate-100 dark:border-slate-700 p-3.5 rounded-2xl hover:bg-primary-50 hover:border-primary-500 transition-all shadow-sm active:scale-95"
                    title="导出台账"
                >
                    <Download className="w-5 h-5" />
                </button>
                {canAdd && (
                    <button 
                        onClick={handleOpenAdd}
                        className="bg-primary-600 text-white px-8 py-3.5 rounded-2xl hover:bg-primary-700 flex items-center gap-2 shadow-2xl shadow-primary-500/30 whitespace-nowrap font-black transition-all active:scale-95 uppercase tracking-widest text-xs"
                    >
                        <Plus className="w-5 h-5" />
                        <span>录入新项</span>
                    </button>
                )}
                <input type="file" ref={fileInputRef} className="hidden" accept=".csv" onChange={handleImport} />
            </div>
        </div>
      </div>

      {/* 增强型统计卡片 */}
      <div className="payment-metrics grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6 mb-10 transition-all">
          {[
              { label: '合同总额', value: filteredPayments.reduce((acc, curr) => acc + (curr.contractAmount || 0), 0), color: 'border-slate-600', hover: 'hover:bg-slate-50 hover:border-slate-300 dark:hover:bg-slate-700/70', icon: JapaneseYen, trend: '合同原价累计' },
              { label: '已回款', value: filteredPayments.reduce((acc, curr) => acc + (curr.receivedAmount || 0), 0), color: 'border-emerald-500', hover: 'hover:bg-emerald-50 hover:border-emerald-300 dark:hover:bg-emerald-950/40', icon: Wallet, trend: '实到资金' },
              { label: '未回款', value: filteredPayments.reduce((acc, curr) => acc + calculateRemaining(curr), 0), color: 'border-orange-500', hover: 'hover:bg-orange-50 hover:border-orange-300 dark:hover:bg-orange-950/40', icon: AlertTriangle, trend: '风险敞口' },
              { label: '已开票', value: filteredPayments.reduce((acc, curr) => acc + (curr.invoicedAmount || 0), 0), color: 'border-primary-500', hover: 'hover:bg-primary-50 hover:border-primary-300 dark:hover:bg-primary-950/40', icon: FileCheck, trend: '票据关联额' }
          ].map((stat, i) => (
              <div key={i} className={`bg-white dark:bg-slate-800 p-5 rounded-3xl border border-slate-100 dark:border-slate-700 border-l-4 ${stat.color} ${stat.hover} shadow-sm transition-all transform hover:scale-[1.03] hover:shadow-2xl group cursor-default relative overflow-hidden`}>
                  <div className="flex justify-between items-start mb-4">
                    <p className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-[0.2em] group-hover:text-primary-600 transition-colors">{stat.label}</p>
                    <stat.icon className="w-5 h-5 text-slate-300 group-hover:text-primary-400 transition-all" />
                  </div>
                  <p className="text-3xl font-black text-slate-900 dark:text-white transition-colors tracking-tighter">
                      {formatCurrency(stat.value)}
                  </p>
                  <div className="mt-4 flex items-center gap-2">
                     <span className="text-[9px] font-black bg-slate-100 dark:bg-slate-700 text-slate-500 px-2 py-1 rounded-lg uppercase tracking-widest">{stat.trend}</span>
                  </div>
                  {/* 装饰性背景 */}
                  <Calculator className="absolute -bottom-6 -right-6 w-24 h-24 text-slate-50 opacity-[0.03] dark:opacity-[0.01] rotate-12 transition-all group-hover:scale-125" />
              </div>
          ))}
      </div>

      <div className="space-y-5 transition-all">
          {groupedPayments.map(group => (
            <div key={group.key} className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-xs font-black tracking-[0.2em] text-slate-500 dark:text-slate-400">{group.label}</h3>
                <span className="rounded-full bg-white px-3 py-1 text-[10px] font-black text-slate-400 shadow-sm dark:bg-slate-800 dark:text-slate-500">{group.items.length} 项</span>
              </div>
              {group.items.map((item) => {
              const remaining = calculateRemaining(item);
              const progress = calculateProgress(item);
              const displayAmount = item.auditedAmount > 0 ? item.auditedAmount : (item.contractAmount + item.variationAmount);
              const isOverdue = getPaymentGroup(item).key === 'overdue';
              const isDueSoon = item.finalPaymentDueDate && new Date(item.finalPaymentDueDate) < new Date(new Date().getTime() + 15 * 86400000) && new Date(item.finalPaymentDueDate) >= new Date() && remaining > 0;
              const canEditItem = canEditPayment(item);
              const isPaidOff = remaining <= 0 && progress >= 100;
              const isFocused = focusTarget?.paymentId === item.id || Boolean(focusTarget?.projectId && item.projectId === focusTarget.projectId);
              const invoiceArchives = getInvoiceArchives(item);
              const canPreviewInvoice = (item.invoicedAmount || 0) > 0 || invoiceArchives.length > 0;

              return (
                <section
                  key={item.id}
                  onClick={() => setSelectedPayment(item)}
                  className={`group cursor-pointer rounded-3xl border-2 px-4 py-3 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-lg ${isPaidOff ? 'border-emerald-300 bg-emerald-50/90 dark:border-emerald-700 dark:bg-emerald-950/25' : 'border-slate-200 bg-white hover:border-primary-300 dark:border-slate-600 dark:bg-slate-800 dark:hover:border-primary-600'} ${isFocused ? 'ring-4 ring-primary-500/20 border-primary-400 dark:border-primary-500' : ''}`}
                >
                  <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedPayment(item)}
                          className={`truncate text-left text-base font-black hover:underline ${isPaidOff ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-900 dark:text-white'}`}
                        >
                          {item.projectName}
                        </button>
                        {isPaidOff && <span className="rounded-full border border-emerald-200 bg-emerald-100 px-2.5 py-1 text-[10px] font-black text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">已100%回款</span>}
                        {item.projectId && <span className="rounded-full bg-primary-50 px-2.5 py-1 text-[10px] font-black text-primary-600 dark:bg-primary-900/30 dark:text-primary-300">已关联工程</span>}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] font-bold text-slate-400">
                        <span>ID: {item.id}</span>
                        <span>负责人: {item.managerName || '-'}</span>
                        <span>甲方: {item.clientContactName || '-'}</span>
                      </div>
                      <div className="mt-2 max-w-3xl rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-bold leading-5 text-slate-700 dark:border-slate-600 dark:bg-slate-900/70 dark:text-slate-200">
                        <span className="mr-2 text-[10px] font-black text-slate-400">条款</span>{item.paymentTerms || '未设定条款'}
                      </div>
                    </div>

                    <div className="grid min-w-full grid-cols-2 gap-2 sm:grid-cols-4 xl:min-w-[540px]">
                      {[
                        ['审定价', displayAmount, item.auditedAmount > 0 ? '审定决算价' : '暂定合同价', 'text-slate-900 dark:text-white'],
                        ['已收', item.receivedAmount || 0, '实际到账', 'text-emerald-600 dark:text-emerald-300'],
                        ['应收余额', remaining, remaining > 0 ? '待追回' : '已结清', remaining > 0 ? 'text-orange-600 dark:text-orange-300' : 'text-slate-400'],
                        ['已开票', item.invoicedAmount || 0, canPreviewInvoice ? '点击预览发票' : '暂无发票', 'text-primary-600 dark:text-primary-300']
                      ].map(([label, value, hint, tone]) => {
                        const isInvoiceMetric = label === '已开票';
                        const isClickable = isInvoiceMetric && canPreviewInvoice;
                        const content = (
                          <>
                            <p className="text-[10px] font-black text-slate-500 dark:text-slate-400">{label}</p>
                            <p className={`mt-0.5 truncate font-mono text-sm font-black ${tone}`}>{Number(value).toLocaleString()}</p>
                            <p className="mt-1 text-[9px] font-black text-slate-500 dark:text-slate-400">{hint}</p>
                          </>
                        );

                        return isClickable ? (
                          <button
                            key={String(label)}
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              openInvoicePreview(item);
                            }}
                            className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-left shadow-sm ring-1 ring-white transition-all hover:border-primary-300 hover:bg-primary-50 dark:border-slate-600 dark:bg-slate-900 dark:ring-slate-700/60 dark:hover:border-primary-600 dark:hover:bg-primary-950/30"
                          >
                            {content}
                          </button>
                        ) : (
                          <div
                            key={String(label)}
                            className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-left shadow-sm ring-1 ring-white transition-all group-hover:border-primary-200 dark:border-slate-600 dark:bg-slate-900 dark:ring-slate-700/60 dark:group-hover:border-primary-700"
                          >
                            {content}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-200 pt-2.5 dark:border-slate-600 md:grid-cols-[1.2fr_0.8fr_auto] md:items-center">
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-black text-slate-400"><span>回款进度</span><span className={progress === 100 ? 'text-emerald-600' : 'text-primary-600'}>{progress}%</span></div>
                      <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-700"><div className={`h-full rounded-full transition-all ${progress === 100 ? 'bg-emerald-500' : 'bg-primary-600'}`} style={{ width: `${progress}%` }} /></div>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[10px] font-black">
                      <span className="rounded-full border border-purple-100 bg-purple-50 px-2.5 py-1 text-purple-700 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">质保: {item.warrantyPeriod || '未约定'}</span>
                      <span className={`rounded-full border px-2.5 py-1 ${isOverdue ? 'border-red-400 bg-red-500 text-white' : isDueSoon ? 'border-orange-200 bg-orange-50 text-orange-700' : 'border-slate-100 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-300'}`}>尾款: {item.finalPaymentDueDate || '-'}</span>
                    </div>
                    <div className="flex justify-end gap-2">
                      {canPreviewInvoice && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            openInvoicePreview(item);
                          }}
                          className="rounded-xl border border-primary-200 bg-primary-50 px-3 py-2 text-[10px] font-black text-primary-700 hover:bg-primary-100 dark:border-primary-800 dark:bg-primary-950/30 dark:text-primary-300"
                        >
                          预览发票
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedPayment(item)}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[10px] font-black text-slate-600 hover:border-primary-300 hover:text-primary-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        查看详情
                      </button>
                      {canAdd && (
                        <>
                        {canEditItem && <button onClick={(event) => { event.stopPropagation(); handleOpenEdit(item); }} className="rounded-2xl border border-slate-100 bg-white p-2.5 text-slate-400 shadow-sm transition hover:text-primary-600 dark:border-slate-700 dark:bg-slate-900"><Edit2 className="h-4 w-4" /></button>}
                        {canDelete && <button onClick={(event) => { event.stopPropagation(); handleRemove(item); }} className="rounded-2xl border border-slate-100 bg-white p-2.5 text-slate-300 shadow-sm transition hover:text-red-500 dark:border-slate-700 dark:bg-slate-900"><Trash2 className="h-4 w-4" /></button>}
                        </>
                      )}
                    </div>
                  </div>
                </section>
              );
              })}
            </div>
          ))}
          {filteredPayments.length === 0 && (
              <div className="rounded-[2rem] border border-dashed border-slate-200 bg-white py-24 text-center text-slate-300 dark:border-slate-700 dark:bg-slate-800">
                  <Calculator className="mx-auto mb-6 h-20 w-20 opacity-10" />
                  <p className="text-lg font-black tracking-[0.25em]">暂无财务结算记录</p>
                  <p className="mt-2 text-xs font-bold opacity-50">请通过右上角录入功能建立第一笔回款档案</p>
              </div>
          )}
      </div>

      {selectedPayment && (() => {
        const remaining = calculateRemaining(selectedPayment);
        const progress = calculateProgress(selectedPayment);
        const displayAmount = selectedPayment.auditedAmount > 0
          ? selectedPayment.auditedAmount
          : selectedPayment.contractAmount + selectedPayment.variationAmount;
        const invoiceArchives = getInvoiceArchives(selectedPayment);
        const relatedArchives = paymentArchives.get(selectedPayment.id) || [];
        const byCategory = new Map<ArchiveCategory, ArchiveItem[]>();
        for (const archive of relatedArchives) {
          const category = getArchiveCategory(archive);
          const group = byCategory.get(category);
          if (group) group.push(archive);
          else byCategory.set(category, [archive]);
        }
        const group = getPaymentGroup(selectedPayment);
        const project = getPaymentProject(selectedPayment);
        const invoiceGap = Math.max((selectedPayment.invoicedAmount || 0) - (selectedPayment.receivedAmount || 0), 0);

        return (
          <div className="fixed inset-0 z-[58] flex items-center justify-center bg-slate-950/70 md:p-4 backdrop-blur-md">
            <div className="flex h-[100dvh] md:h-auto md:max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden md:rounded-[2.5rem] bg-white shadow-2xl dark:bg-slate-800">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-6 py-5 dark:border-slate-700 dark:bg-slate-900">
                <div className="min-w-0">
                  <p className="text-[10px] font-black tracking-[0.24em] text-primary-600">工程回款详情</p>
                  <h3 className="mt-2 truncate text-2xl font-black text-slate-900 dark:text-white">{selectedPayment.projectName}</h3>
                  <div className="mt-2 flex flex-wrap gap-2 text-[10px] font-black text-slate-500">
                    <span>ID: {selectedPayment.id}</span>
                    <span>负责人: {selectedPayment.managerName || '-'}</span>
                    <span>甲方: {selectedPayment.clientContactName || '-'}</span>
                    {project && <span>工程状态: {project.status}</span>}
                  </div>
                </div>
                <button onClick={() => setSelectedPayment(null)} className="rounded-2xl border border-slate-200 bg-white p-3 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
              </div>

              <div className="overflow-y-auto p-6 custom-scrollbar">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  {[
                    ['审定价', displayAmount, selectedPayment.auditedAmount > 0 ? '审定决算价' : '合同价+增减项', 'text-slate-900 dark:text-white'],
                    ['已回款', selectedPayment.receivedAmount || 0, '实际到账', 'text-emerald-600 dark:text-emerald-300'],
                    ['应收余额', remaining, remaining > 0 ? '待追回' : '已结清', remaining > 0 ? 'text-orange-600 dark:text-orange-300' : 'text-emerald-600 dark:text-emerald-300'],
                    ['已开票', selectedPayment.invoicedAmount || 0, invoiceArchives.length > 0 ? `${invoiceArchives.length} 份发票档案` : '未匹配档案', 'text-primary-600 dark:text-primary-300']
                  ].map(([label, value, hint, tone]) => (
                    <div key={String(label)} className="rounded-3xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900">
                      <p className="text-[10px] font-black tracking-widest text-slate-500">{label}</p>
                      <p className={`mt-2 font-mono text-2xl font-black ${tone}`}>{formatCurrency(Number(value))}</p>
                      <p className="mt-2 text-[10px] font-bold text-slate-400">{hint}</p>
                    </div>
                  ))}
                </div>

                <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_0.9fr]">
                  <div className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
                    <div className="mb-4 flex items-center justify-between">
                      <h4 className="text-sm font-black text-slate-900 dark:text-white">回款进度</h4>
                      <span className="rounded-full bg-primary-50 px-3 py-1 text-xs font-black text-primary-600 dark:bg-primary-900/30 dark:text-primary-300">{progress}%</span>
                    </div>
                    <div className="h-3 rounded-full bg-slate-100 dark:bg-slate-700">
                      <div className={`h-full rounded-full ${progress >= 100 ? 'bg-emerald-500' : 'bg-primary-600'}`} style={{ width: `${progress}%` }} />
                    </div>
                    <div className="mt-4 grid grid-cols-2 gap-2 text-xs font-bold text-slate-500">
                      <span>分组：{group.label}</span>
                      <span>尾款截止：{selectedPayment.finalPaymentDueDate || '-'}</span>
                      <span>质保：{selectedPayment.warrantyPeriod || '未约定'}</span>
                      <span>开票未回：{formatCurrency(invoiceGap)}</span>
                    </div>
                  </div>

                  <div className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
                    <h4 className="text-sm font-black text-slate-900 dark:text-white">工程关联</h4>
                    <div className="mt-4 space-y-2 text-xs font-bold text-slate-500">
                      <p>工程编号：{project?.code || '未找到关联工程'}</p>
                      <p>工程名称：{project?.name || selectedPayment.projectName}</p>
                      <p>客户单位：{project?.clientName || '-'}</p>
                      {relatedArchives.length > 0 && <button type="button" onClick={() => projectArchivesRef.current?.focus()} className="font-black text-primary-700 hover:underline dark:text-primary-300">查看工程资料（{relatedArchives.length}）</button>}
                    </div>
                  </div>
                </div>

                <div className="mt-5 rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
                  <h4 className="text-sm font-black text-slate-900 dark:text-white">支付条款</h4>
                  <p className="mt-3 rounded-2xl bg-slate-50 p-4 text-sm font-bold leading-7 text-slate-700 dark:bg-slate-950 dark:text-slate-200">{selectedPayment.paymentTerms || '未录入支付条款'}</p>
                </div>

                <ReceiptLedger key={selectedPayment.id} payment={selectedPayment} save={onReceipt} editable={canEditPayment(selectedPayment)}/>
                <div ref={projectArchivesRef} tabIndex={-1} aria-labelledby="payment-archives-heading" className="mt-5 rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
                  <div className="mb-4 flex items-center justify-between">
                    <h4 id="payment-archives-heading" className="text-sm font-black text-slate-900 dark:text-white">工程资料</h4>
                    <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-black text-slate-500 dark:bg-slate-800">{relatedArchives.length} 份</span>
                  </div>
                  {relatedArchives.length > 0 ? (
                    <div className="space-y-4">
                      {(Object.entries(archiveCategories) as [ArchiveCategory, string][]).map(([category, label]) => {
                        const items = byCategory.get(category);
                        if (!items?.length) return null;
                        return (
                          <section key={category} className="space-y-2">
                            <h5 className="text-xs font-black text-slate-600 dark:text-slate-300">{label} · {items.length} 份</h5>
                            {items.map(archive => {
                              const downloadUrl = getArchiveUrl(archive.url, true);
                              return (
                                <div key={archive.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950 sm:flex-nowrap">
                                  <div className="min-w-0 flex-1">
                                    <p className="break-words text-sm font-black text-slate-900 dark:text-white">{textOrEmpty(archive.title) || '未命名资料'}</p>
                                    <p className="mt-1 text-[10px] font-bold text-slate-500">{textOrEmpty(archive.fileType)} · {textOrEmpty(archive.uploadDate).split('T')[0] || '-'}</p>
                                  </div>
                                  {downloadUrl ? (
                                    <div className="flex shrink-0 gap-2">
                                      <button type="button" onClick={() => setPreviewItem(archive)} aria-label={`预览 ${archive.title}`} className="rounded-xl bg-primary-600 px-4 py-2 text-xs font-black text-white hover:bg-primary-700">预览</button>
                                      <a href={downloadUrl} download aria-label={`下载 ${archive.title}`} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">下载</a>
                                    </div>
                                  ) : <span className="text-xs text-slate-500">文件不可用</span>}
                                </div>
                              );
                            })}
                          </section>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-200 p-4 text-sm text-slate-500 dark:border-slate-700">
                      {project || selectedPayment.projectId ? '当前工程暂无可查看的资料。' : '该回款记录尚未关联工程，请在编辑回款时选择对应工程。'}
                    </div>
                  )}
                </div>

                <div className="mt-6 flex justify-end gap-3">
                  {canEditPayment(selectedPayment) && (
                    <button onClick={() => { handleOpenEdit(selectedPayment); setSelectedPayment(null); }} className="rounded-2xl border border-slate-200 bg-white px-5 py-3 text-xs font-black text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                      编辑回款
                    </button>
                  )}
                  <button onClick={() => setSelectedPayment(null)} className="rounded-2xl bg-primary-600 px-6 py-3 text-xs font-black text-white hover:bg-primary-700">关闭详情</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {previewItem && (() => {
        const url = getArchiveUrl(previewItem.url);
        const fileType = textOrEmpty(previewItem.fileType).trim().toUpperCase().replace(/^\./, '');
        return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md">
          <div role="dialog" aria-modal="true" aria-labelledby="payment-archive-title" className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-[2rem] bg-white shadow-2xl dark:bg-slate-800">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-4 dark:border-slate-700 dark:bg-slate-900 sm:px-6">
              <div className="min-w-0">
                <p className="text-xs font-black text-primary-600">{archiveCategories[getArchiveCategory(previewItem)]}预览</p>
                <h3 id="payment-archive-title" className="mt-1 truncate text-lg font-black text-slate-900 dark:text-white">{textOrEmpty(previewItem.title) || '未命名资料'}</h3>
                <p className="mt-1 text-xs font-bold text-slate-500">{textOrEmpty(previewItem.projectName)} · {fileType}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {url && <a href={getArchiveUrl(url, true)} download className="rounded-2xl bg-primary-600 px-3 py-3 text-xs font-black text-white hover:bg-primary-700 sm:px-5">下载原件</a>}
                <button type="button" onClick={() => setPreviewItem(null)} aria-label="关闭资料预览" className="rounded-2xl border border-slate-200 bg-white p-3 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
              </div>
            </div>
            <div className="min-h-0 flex-1 bg-slate-100 p-2 dark:bg-slate-950 sm:p-5">
              <React.Suspense fallback={<div role="status" className="flex h-full items-center justify-center text-sm text-slate-500">正在加载预览…</div>}>
                {url && fileType === 'PDF' ? <PdfPreview src={url} title={previewItem.title} /> :
                  url && ['DOCX', 'XLS', 'XLSX', 'CSV'].includes(fileType) ? <ArchiveOfficePreview key={url} url={url} fileType={fileType} /> :
                  url && ['JPG', 'JPEG', 'PNG', 'GIF', 'WEBP'].includes(fileType) ? (
                    <img src={url} alt={previewItem.title} className="mx-auto h-full max-w-full rounded-2xl object-contain" />
                  ) : url && ['MP4', 'MOV', 'WEBM'].includes(fileType) ? (
                    <video src={url} controls playsInline preload="metadata" className="mx-auto h-full max-w-full rounded-2xl bg-black" />
                  ) : url && ['MP3', 'WAV'].includes(fileType) ? (
                    <div className="flex h-full items-center justify-center"><audio src={url} controls preload="metadata" className="max-w-full" /></div>
                  ) : (
                    <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-4 text-center text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                      {url ? '此格式请点击右上角「下载原件」后查看。' : '此文件不可用，请核对工程档案中的附件。'}
                    </div>
                  )}
              </React.Suspense>
            </div>
          </div>
        </div>
        );
      })()}

      {isModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-md p-4 transition-all">
            <div className="bg-white dark:bg-slate-800 w-full max-w-4xl rounded-[3rem] p-10 shadow-[0_40px_100px_-15px_rgba(0,0,0,0.3)] animate-in zoom-in-95 max-h-[95vh] overflow-y-auto border-4 border-white dark:border-slate-700 transition-all custom-scrollbar">
                <div className="flex justify-between items-center mb-10 border-b border-slate-100 dark:border-slate-700 pb-8 transition-all">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-primary-600 rounded-2xl shadow-xl shadow-primary-500/20"><Calculator className="w-7 h-7 text-white" /></div>
                        <div>
                            <h3 className="text-2xl font-black text-slate-800 dark:text-white transition-colors">{editingItem ? '更新结算档案' : '录入新工程结算凭证'}</h3>
                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-1">Payment & Accounting Record</p>
                        </div>
                    </div>
                    <button disabled={isSavingPayment} onClick={() => setIsModalOpen(false)} className="p-4 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-all group active:scale-90">
                        <X className="w-8 h-8 text-slate-50 group-hover:rotate-90 transition-transform" />
                    </button>
                </div>

                <div className="space-y-10 transition-all">
                    <div className="bg-slate-50 dark:bg-slate-900/50 p-8 rounded-[2.5rem] border-2 border-slate-100 dark:border-slate-700 shadow-inner transition-all">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                            <div>
                                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2 pl-1">选择关联系统项目</label>
                                <select 
                                    className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 outline-none focus:border-primary-500 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black transition-all shadow-sm"
                                    disabled={!!editingItem?.receiptLedger?.length} value={formData.projectId}
                                    onChange={e => handleProjectChange(e.target.value)}
                                >
                                    <option value="">-- 手动录入模式 --</option>
                                    {projects.map(p => (
                                        <option key={p.id} value={p.id}>{p.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="md:col-span-2">
                                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2 pl-1">工程项目全称 *</label>
                                <input 
                                    className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-6 py-4 outline-none focus:border-primary-500 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black transition-all shadow-sm"
                                    value={formData.projectName}
                                    onChange={e => setFormData({...formData, projectName: e.target.value})}
                                    placeholder="输入完整的工程项目名称"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2 pl-1">工程责任经理</label>
                                <input 
                                    className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-6 py-4 outline-none focus:border-primary-500 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black transition-all shadow-sm"
                                    value={formData.managerName}
                                    onChange={e => setFormData({...formData, managerName: e.target.value})}
                                    list="managers-list"
                                    placeholder="输入或选择项目经理"
                                />
                                <datalist id="managers-list">{users.map(u => <option key={u.id} value={u.nickname} />)}</datalist>
                            </div>
                            <div className="md:col-span-2">
                                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2 pl-1">甲方业务对接人</label>
                                <div className="flex gap-4">
                                    {formData.projectId && getAvailableContacts().length > 0 && (
                                        <select 
                                            className="w-1/3 border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-4 py-4 outline-none text-[11px] bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black transition-all shadow-sm"
                                            onChange={e => setFormData({...formData, clientContactName: e.target.value})}
                                            value={getAvailableContacts().find(c => c.name === formData.clientContactName) ? formData.clientContactName : ''}
                                        >
                                            <option value="">快捷选择</option>
                                            {getAvailableContacts().map(c => (
                                                <option key={c.id} value={c.name}>{c.name} ({c.role})</option>
                                            ))}
                                        </select>
                                    )}
                                    <input 
                                        className="flex-1 border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-6 py-4 outline-none focus:border-primary-500 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black transition-all shadow-sm"
                                        value={formData.clientContactName}
                                        onChange={e => setFormData({...formData, clientContactName: e.target.value})}
                                        placeholder="填写甲方联系人姓名"
                                    />
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8 transition-all">
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 pl-1">合同启动原价 (¥)</label>
                            <input type="number" step="0.01" className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 outline-none focus:border-primary-500 text-base font-mono font-black bg-white dark:bg-slate-800 text-slate-900 dark:text-white transition-all shadow-sm" value={formData.contractAmount} onChange={e => setFormData({...formData, contractAmount: e.target.value})} />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 pl-1">增减项变更总额 (¥)</label>
                            <input type="number" step="0.01" className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 outline-none focus:border-primary-500 text-base font-mono font-black bg-white dark:bg-slate-800 text-slate-900 dark:text-white transition-all shadow-sm" value={formData.variationAmount} onChange={e => setFormData({...formData, variationAmount: e.target.value})} placeholder="+ / -" />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 pl-1">竣工送审价总额 (¥)</label>
                            <input type="number" step="0.01" className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 outline-none focus:border-primary-500 text-base font-mono font-black bg-white dark:bg-slate-800 text-slate-900 dark:text-white transition-all shadow-sm" value={formData.submissionAmount} onChange={e => setFormData({...formData, submissionAmount: e.target.value})} />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-primary-600 uppercase tracking-widest mb-2 pl-1">最终审计审定价 (¥)</label>
                            <input type="number" step="0.01" className="w-full border-4 border-primary-100 dark:border-primary-800 rounded-2xl px-5 py-4 outline-none focus:ring-8 focus:ring-primary-500/5 focus:border-primary-500 text-base font-mono font-black bg-primary-50/20 dark:bg-slate-950 text-primary-700 dark:text-primary-300 transition-all shadow-sm" value={formData.auditedAmount} onChange={e => setFormData({...formData, auditedAmount: e.target.value})} placeholder="留空则沿用合同总价" />
                        </div>
                    </div>

                    <div className="pt-10 border-t-2 border-slate-100 dark:border-slate-700 grid grid-cols-1 lg:grid-cols-4 gap-8 transition-all">
                        <div className="lg:col-span-4">
                            <label className="block text-[10px] font-black text-slate-500 uppercase tracking-[0.2em] mb-3 pl-1">约定支付条款 (里程碑节点描述)</label>
                            <input className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-[1.5rem] px-6 py-5 outline-none focus:border-primary-500 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black transition-all shadow-sm" value={formData.paymentTerms} onChange={e => setFormData({...formData, paymentTerms: e.target.value})} placeholder="例如：预付30% (启动后10日) - 进场50% - 验收20%" />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-emerald-600 uppercase tracking-widest mb-2 pl-1">{editingItem?.receiptLedger?.length ? "已回款（在详情中逐笔登记）" : "期初已回款额 (¥)"}</label>
                            <input type="number" step="0.01" className="w-full border-2 border-emerald-100 dark:border-emerald-800 bg-emerald-50/40 dark:bg-slate-950 rounded-2xl px-5 py-4 outline-none focus:ring-4 focus:ring-emerald-500/10 focus:border-emerald-500 text-base font-mono font-black text-emerald-700 dark:text-emerald-400 transition-all shadow-sm" readOnly={!!editingItem?.receiptLedger?.length} value={formData.receivedAmount} onChange={e => setFormData({...formData, receivedAmount: e.target.value})} />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 pl-1">累计开票总额 (¥)</label>
                            <input type="number" step="0.01" className="w-full border-2 border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 outline-none focus:border-primary-500 text-base font-mono font-black bg-white dark:bg-slate-800 text-slate-900 dark:text-white transition-all shadow-sm" value={formData.invoicedAmount} onChange={e => setFormData({...formData, invoicedAmount: e.target.value})} />
                        </div>
                        
                        <div>
                            <label className="block text-[10px] font-black text-purple-600 uppercase tracking-widest mb-2 pl-1">合同质保期限 (年)</label>
                            <select className="w-full border-2 border-purple-100 dark:border-purple-800 bg-purple-50/20 dark:bg-slate-950 rounded-2xl px-5 py-4 outline-none focus:border-purple-500 text-sm font-black text-purple-800 dark:text-purple-300 transition-all shadow-sm" value={formData.warrantyPeriod} onChange={e => setFormData({...formData, warrantyPeriod: e.target.value})}>
                                <option value="">未约定</option>
                                {[1, 2, 3, 5, 8, 10].map(year => (<option key={year} value={`${year}年`}>{year}年</option>))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-[10px] font-black text-orange-600 uppercase tracking-widest mb-2 pl-1">尾款清算截止预警</label>
                            <input type="date" className="w-full border-2 border-orange-100 dark:border-orange-800 bg-orange-50/20 dark:bg-slate-950 rounded-2xl px-5 py-4 outline-none focus:border-orange-500 text-sm font-black text-orange-800 dark:text-orange-300 transition-all shadow-sm" value={formData.finalPaymentDueDate} onChange={e => setFormData({...formData, finalPaymentDueDate: e.target.value})} />
                        </div>
                    </div>
                </div>

                <div className="flex justify-end gap-5 mt-16 border-t-2 border-slate-50 dark:border-slate-700 pt-10 transition-all">
                    <button disabled={isSavingPayment} onClick={() => setIsModalOpen(false)} className="px-10 py-4 text-slate-500 font-black uppercase tracking-widest text-xs transition-colors hover:text-slate-700">放弃录入</button>
                    <button disabled={isSavingPayment} onClick={handleSave} className="px-14 py-4 bg-primary-600 text-white rounded-[1.5rem] font-black shadow-2xl shadow-primary-500/40 flex items-center gap-3 transition-all active:scale-95 uppercase tracking-widest text-xs hover:bg-primary-700">
                        <Save className="w-5 h-5" /> 同步至回款台账
                    </button>
                </div>
            </div>
          </div>
      )}
    </div>
  );
};

export default PaymentDashboard;
