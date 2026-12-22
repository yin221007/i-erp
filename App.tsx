import type {ChatSummary} from './lib/useChatHistory';
import MobileNav from './components/MobileNav';
import type { DraftMap } from './components/TeamChat';
import { pendingApprovalIds } from './lib/approval-flow.js';
import { 
  INITIAL_PROJECTS, 
  INITIAL_CLIENTS, 
  INITIAL_EQUIPMENT, 
  INITIAL_DOCS, 
  INITIAL_SCHEDULE,
  INITIAL_ARCHIVES,
  INITIAL_PRODUCTION,
  INITIAL_USERS,
  INITIAL_SETTINGS,
  INITIAL_USER_PREFS, 
  INITIAL_PAYMENTS, 
  INITIAL_MESSAGES,
  INITIAL_CHANNELS,
  INITIAL_WORKFLOW,
  RESTRICTED_MODULES,
  ALLOWED_DEPARTMENTS_FOR_CORE
} from './constants';
import { 
  Project, Client, Equipment, Contact, ArchiveItem, ProjectProduction, User, 
  WorkflowNode, AppSettings, DocItem, Notification as AppNotification, 
  NotificationType, ScheduleItem, PaymentRecord, Approval, WorkLogEntry, 
  ChatMessage, ChatChannel, TaskStatus, NotificationCategory, UserPreferences,
  ChatAnnouncement, RecycleBinItem, Attachment
} from './types';
import React, {
  lazy,
  Suspense,
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef
} from 'react';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import NotificationToast from './components/NotificationToast';
import Login from './components/Login';
import {
  getProductionWriteRequest,
  normalizeProductionRecord
} from './lib/production-records.js';
import {
  API_URL,
  apiFetch,
  apiJson,
  setUnauthorizedHandler
} from './lib/api';
import {
  getPollPlan,
  POLL_TICK_MILLISECONDS
} from './lib/polling.js';

const ProjectList = lazy(() => import('./components/ProjectList'));
const ProjectWorkflow = lazy(() => import('./components/ProjectWorkflow'));
const ClientManager = lazy(() => import('./components/ClientManager'));
const EquipmentLibrary = lazy(() => import('./components/EquipmentLibrary'));
const DailySchedule = lazy(() => import('./components/DailySchedule'));
const Documentation = lazy(() => import('./components/Documentation'));
const EngineeringArchives = lazy(
  () => import('./components/EngineeringArchives')
);
const ProductionProgress = lazy(
  () => import('./components/ProductionProgress')
);
const UserManager = lazy(() => import('./components/UserManager'));
const SystemSettings = lazy(() => import('./components/SystemSettings'));
const PaymentDashboard = lazy(() => import('./components/PaymentDashboard'));
const ApprovalManager = lazy(() => import('./components/ApprovalManager'));
const WorkLogManager = lazy(() => import('./components/WorkLogManager'));
const TeamChat = lazy(() => import('./components/TeamChat'));
const EmailClient = lazy(() => import('./components/EmailClient'));
const UserPreferencesModal = lazy(
  () => import('./components/UserPreferencesModal')
);
const AICenter = lazy(() => import('./components/AICenter'));
const RecycleBin = lazy(() => import('./components/RecycleBin'));
const HomeDashboard = lazy(() => import('./components/HomeDashboard'));

type NavigationContext = {
  approvalId?: string;
  projectId?: string;
  productionProjectId?: string;
  paymentId?: string;
  paymentProjectId?: string;
  returnToHomeDrilldown?: {
    title: string;
    subtitle: string;
    entries: any[];
    emptyText: string;
  };
};

function App() {
  // ==================================================================================
  // 1. UI STATE MANAGEMENT
  // ==================================================================================
  const [activeView, setActiveView] = useState<string>('home');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => localStorage.getItem('ierp_sidebar_collapsed') === '1');
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const [targetProductionProjectId, setTargetProductionProjectId] = useState<string | null>(null);
  const [targetApprovalId, setTargetApprovalId] = useState<string>();
  const [targetPaymentFocus, setTargetPaymentFocus] = useState<{ paymentId?: string; projectId?: string } | null>(null);
  const [homeReturnDrilldown, setHomeReturnDrilldown] = useState<NavigationContext['returnToHomeDrilldown'] | null>(null);
  const [isLoaded, setIsLoaded] = useState<boolean>(false); 
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'offline' | 'connecting'>('connecting');
  
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
      return (localStorage.getItem('ierp_theme') as 'light' | 'dark') || 'light';
  });

  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isUserPrefsOpen, setIsUserPrefsOpen] = useState<boolean>(false); 

  // ==================================================================================
  // 2. DATA STATE MANAGEMENT
  // ==================================================================================
  const [users, setUsers] = useState<User[]>(INITIAL_USERS);
  const [projects, setProjects] = useState<Project[]>(INITIAL_PROJECTS);
  
  const [clients, setClients] = useState<Client[]>([]);
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [schedule, setSchedule] = useState<ScheduleItem[]>([]);
  const [docs, setDocs] = useState<DocItem[]>([]);
  const [archives, setArchives] = useState<ArchiveItem[]>([]);
  const [productionData, setProductionData] = useState<ProjectProduction[]>([]);
  const [paymentRecords, setPaymentRecords] = useState<PaymentRecord[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [workLogs, setWorkLogs] = useState<WorkLogEntry[]>([]);
  const [recycleBin, setRecycleBin] = useState<RecycleBinItem[]>([]);
  
  const [mailDraft, setMailDraft] = useState({to:'',subject:'',body:''});
  const [sendingMail, setSendingMail] = useState(false);
  const [drafts, setDrafts] = useState<DraftMap>({});
  const [chatSummary,setChatSummary]=useState<ChatSummary|null>(null);
  // 旧版 API 返回数组。新版全局只读取频道摘要，正文进入会话后按需拉取。
  const acceptChat = (data:ChatSummary|ChatMessage[])=>{
    if(Array.isArray(data)){setChatSummary(null);setMessages(data);return;}
    if(!Array.isArray(data?.channels))return;
    setChatSummary(data);
    setMessages([]);
  };
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [announcements, setAnnouncements] = useState<ChatAnnouncement[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string>(''); 
  const [chatLastReadMap, setChatLastReadMap] = useState<Record<string, string>>({});

  const [aiMessages, setAiMessages] = useState<any[]>([]);
  const [sessionAnnouncementsRead, setSessionAnnouncementsRead] = useState<boolean>(false);

  const [appSettings, setAppSettings] = useState<AppSettings>(INITIAL_SETTINGS);
  const displayLogoUrl = useMemo(
    () => appSettings.logoUrl?.startsWith('/api/uploads/')
      ? `${API_URL}/branding/logo`
      : appSettings.logoUrl,
    [appSettings.logoUrl]
  );
  const displaySettings = useMemo(
    () => ({ ...appSettings, logoUrl: displayLogoUrl }),
    [appSettings, displayLogoUrl]
  );

  const [userPrefs, setUserPrefs] = useState<UserPreferences>(INITIAL_USER_PREFS);

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const lastNotificationRef = useRef<{ id: string, time: number }>({ id: '', time: 0 });
  const lastNotifiedMessageIdRef = useRef<string>('');

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<User>(INITIAL_USERS[0]);
  
  const activeSession = useRef(false);
  const writeGeneration = useRef(0);
  const stateRef = useRef({
    currentUser,
    activeView,
    activeChannelId,
    isSettingsOpen
  });
  useEffect(() => {
    stateRef.current = {
      currentUser,
      activeView,
      activeChannelId,
      isSettingsOpen
    };
  }, [currentUser, activeView, activeChannelId, isSettingsOpen]);

  // ==================================================================================
  // 3. EFFECTS & INITIALIZATION
  // ==================================================================================

  useEffect(() => {
      // 旧版本曾缓存业务数据；升级后立即清除，仅保留界面偏好。
      for (const key of ['users', 'projects', 'clients', 'equipment', 'settings']) {
          localStorage.removeItem(`ierp_${key}`);
      }
  }, []);

  useEffect(() => {
      localStorage.setItem('ierp_sidebar_collapsed', sidebarCollapsed ? '1' : '0');
  }, [sidebarCollapsed]);

  useEffect(() => {
      if (theme === 'dark') {
          document.documentElement.classList.add('dark');
      } else {
          document.documentElement.classList.remove('dark');
      }
      localStorage.setItem('ierp_theme', theme);
  }, [theme]);

  useEffect(() => {
      document.body.setAttribute('data-theme', userPrefs.themeColor || 'blue');
      
      let baseSize = '16px';
      switch (userPrefs.fontSize) {
          case 'small': baseSize = '14px'; break;
          case 'medium': baseSize = '16px'; break;
          case 'large': baseSize = '18px'; break;
          case 'xlarge': baseSize = '20px'; break;
          default: baseSize = '16px';
      }
      document.documentElement.style.fontSize = baseSize;
  }, [userPrefs.themeColor, userPrefs.fontSize]);

  useEffect(() => {
      const link = document.querySelector("link[rel~='icon']") as HTMLLinkElement;
      if (link) {
          link.href = displayLogoUrl || '/icon.png';
      } else {
          const newLink = document.createElement('link');
          newLink.rel = 'icon';
          newLink.href = displayLogoUrl || '/icon.png';
          document.head.appendChild(newLink);
      }
  }, [displayLogoUrl, appSettings.appName]);

  useEffect(() => {
      if (isAuthenticated && connectionStatus === 'offline') {
          const retry = setTimeout(() => void fetchData(stateRef.current.currentUser.id), 10000);
          return () => clearTimeout(retry);
      }
      if (!isAuthenticated || connectionStatus !== 'connected') return;
      const interval = setInterval(() => {
          pollUpdates();
      }, POLL_TICK_MILLISECONDS);
      const refresh = () => {
        if (!document.hidden) {
          lastViewPollRef.current = lastGlobalPollRef.current = 0;
          void pollUpdates();
        }
      };
      document.addEventListener('visibilitychange',refresh);
      window.addEventListener('online',refresh);
      return () => {
        clearInterval(interval);
        document.removeEventListener('visibilitychange',refresh);
        window.removeEventListener('online',refresh);
      };
  }, [isAuthenticated, connectionStatus]);

  useEffect(() => {
    const clearSession = () => {
      // 重新创建整个工作区，注销前发出的异步响应也无法进入下一个账号。
      if (activeSession.current) {
        activeSession.current = false;
        window.location.reload();
      }
      setActiveChannelId('');
      lastSentRead.current.clear();
      setChatLastReadMap({});
      setMessages([]);
      setChatSummary(null);
      setChannels([]);
      setDrafts({});
      setMailDraft({to:'',subject:'',body:''});
      setIsAuthenticated(false);
      setCurrentUser(INITIAL_USERS[0]);
      setConnectionStatus('offline');
    };
    setUnauthorizedHandler(clearSession);

    const restoreSession = async () => {
      try {
        const { user } = await apiJson<{ user: User }>(`${API_URL}/auth/me`);
        activeSession.current = true;
        setCurrentUser(user);
        setIsAuthenticated(true);
        localStorage.removeItem(`ierp_prefs_${user.id}`);
        setUserPrefs({ ...INITIAL_USER_PREFS, ...(user.preferences || {}) });
        await fetchData(user.id);
      } catch {
        clearSession();
        setIsLoaded(true);
      }
    };
    restoreSession();
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
      if (isAuthenticated && activeView === 'chat' && announcements.length > 0) {
          setSessionAnnouncementsRead(true);
      }
  }, [activeView, announcements.length, isAuthenticated]);

  // ==================================================================================
  // 4. HELPER FUNCTIONS
  // ==================================================================================

  const safeJson = async (response: Response) => {
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const text = await response.text();
      try {
          return JSON.parse(text);
      } catch (e) {
          return [];
      }
  };

  const sendBrowserNotification = (title: string, body: string, category: NotificationCategory) => {
      const prefs = userPrefs; 
      if (!prefs.enableBrowser) return;
      const typeKey = category.toLowerCase() as keyof typeof prefs.types;
      if (!prefs.types[typeKey]) return;
      
      if (!('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;

      const notifId = `${title}-${body}`;
      const now = Date.now();
      if (lastNotificationRef.current.id === notifId && (now - lastNotificationRef.current.time) < 3000) return; 
      lastNotificationRef.current = { id: notifId, time: now };

      try { 
          const notification = new Notification(title, { 
              body, 
              icon: displayLogoUrl || '/icon.png',
              tag: category,
              requireInteraction: false
          });
          notification.onclick = function(event) {
              event.preventDefault();
              window.focus();
              notification.close();
          };
      } catch (e) { 
          console.error("Notification error", e);
      }
  };

  const notify = (message: string, type: NotificationType = 'success', details?: string, category: NotificationCategory = 'System', relatedId?: string) => {
    const id = Date.now().toString() + Math.random().toString(36).substring(2);
    
    if (category === 'Chat' || category === 'Approval' || category === 'Task') {
        sendBrowserNotification(type === 'error' ? '系统提醒' : 'i ERP 消息', message, category);
    }

    const newNotification: AppNotification = { 
        id, message, details, type, category, timestamp: new Date().toISOString(), read: false, isVisible: true, relatedId 
    };
    setNotifications(prev => [newNotification, ...prev].slice(0, 100));
    setTimeout(() => { setNotifications(prev => prev.map(n => n.id === id ? { ...n, isVisible: false } : n)); }, 3000);
  };

  const dismissToast = (id: string) => setNotifications(prev => prev.map(n => n.id === id ? { ...n, isVisible: false } : n));
  const markAllNotificationsAsRead = () => setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  const handleDeleteNotification = (id: string) => setNotifications(prev => prev.filter(n => n.id !== id));

  const syncToBackend = async (resource: string, method: string, data: any, id?: string) => {
      try {
          const url = id ? `${API_URL}/${resource}/${id}` : `${API_URL}/${resource}`;
          const res = await apiFetch(url, {
              method,
              ...(resource === 'messages' && typeof AbortSignal.timeout === 'function' ? {signal:AbortSignal.timeout(30000)} : {}),
              ...(method === 'DELETE' && Object.keys(data || {}).length === 0
                ? {}
                : { json: data })
          });
          if (!res.ok) {
              const errData = await res.json().catch(() => ({}));
              if (res.status === 403) {
                  notify(errData.error || '操作被拒绝：您没有权限修改此数据。', 'error', undefined, 'System');
                  throw new Error('Forbidden');
              }
              const syncError = new Error(
                errData.error || `Failed to sync ${resource}: ${res.status}`
              ) as Error & { status?: number };
              syncError.status = res.status;
              throw syncError;
          }
          writeGeneration.current += 1;
          return res;
      } catch (error) {
          console.error(`[Sync Engine] Fatal for ${resource}:`, error);
          throw error;
      }
  };

  const rollbackAfterSyncFailure = (message = '同步失败，已恢复服务器最新数据') => {
      notify(message, 'error', undefined, 'System');
      fetchData();
  };

  const syncToBackendOrRollback = async (resource: string, method: string, data: any, id?: string, failureMessage?: string) => {
      try {
          await syncToBackend(resource, method, data, id);
          return true;
      } catch {
          rollbackAfterSyncFailure(failureMessage);
          return false;
      }
  };

  const handleProtectedDelete = async (item: any, resourceType: string, itemName: string, deleteCallback: (id: string) => void) => {
      const ownerId = item.creatorId || (resourceType === 'projects' && item.managerId) ||
          (resourceType === 'archives' && item.uploaderId) || (['worklogs', 'schedule'].includes(resourceType) && item.userId);
      const isOwner = ownerId === currentUser.id;
      const isSuperAdmin = currentUser.isDefaultAdmin;
      
      const createdAt = new Date(item.createdAt || item.uploadDate || '');
      const now = new Date();
      const hoursDiff = (now.getTime() - createdAt.getTime()) / (1000 * 60 * 60);

      if (isSuperAdmin || (isOwner && hoursDiff >= 0 && hoursDiff < 24)) {
          if (window.confirm(`确定要删除 ${itemName} 吗？数据将被移动至回收站。`)) {
              deleteCallback(item.id);
          }
      } else {
          if (window.confirm(`此记录需要超级管理员审批后才能删除。是否发起删除申请？`)) {
              const superAdmin = users.find(u => u.isDefaultAdmin);
              const nowISO = new Date().toISOString();
              const approvalContent = `申请删除类型为 ${resourceType} 的项目：${itemName} (ID: ${item.id})。申请人：${currentUser.nickname}。`;
              const newApproval: Approval = {
                  id: Math.random().toString(36).substr(2, 9),
                  title: `[删除申请] ${itemName}`,
                  type: 'Deletion',
                  applicantId: currentUser.id,
                  applicantName: currentUser.nickname,
                  department: currentUser.department,
                  
                  strategy: 'OR_SIGN', 
                  approverIds: [superAdmin?.id || 'u-1'],
                  approverNamesDisplay: superAdmin?.nickname || '超级管理员',

                  status: 'Pending',
                  currentContent: approvalContent,
                  currentAttachments: [],
                  versions: [{
                    version: 1,
                    content: approvalContent,
                    attachments: [],
                    submittedAt: nowISO,
                    outcomes: []
                  }],
                  createdAt: nowISO,
                  updatedAt: nowISO,
                  relatedId: item.id,
                  relatedType: resourceType
              };
              const created = await handleAddApproval(newApproval);
              if (created) {
                notify('删除申请已提交', 'info', '申请已发送至超级管理员，获批后系统将自动执行删除。', 'Approval');
              }
          }
      }
  };

  // ==================================================================================
  // 5. DATA FETCHING & POLLING
  // ==================================================================================

  const fetchData = async (authenticatedUserId = currentUser.id) => {
    setConnectionStatus('connecting');

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000); 

        const responses = await Promise.allSettled([
            apiFetch(`${API_URL}/projects`, { signal: controller.signal }),
            apiFetch(`${API_URL}/clients`, { signal: controller.signal }),
            apiFetch(`${API_URL}/equipment`, { signal: controller.signal }),
            apiFetch(`${API_URL}/schedule`, { signal: controller.signal }),
            apiFetch(`${API_URL}/docs`, { signal: controller.signal }),
            apiFetch(`${API_URL}/archives`, { signal: controller.signal }),
            apiFetch(`${API_URL}/production`, { signal: controller.signal }),
            apiFetch(`${API_URL}/users`, { signal: controller.signal }),
            apiFetch(`${API_URL}/settings`, { signal: controller.signal }),
            apiFetch(`${API_URL}/payments`, { signal: controller.signal }),
            apiFetch(`${API_URL}/approvals`, { signal: controller.signal }),
            apiFetch(`${API_URL}/worklogs`, { signal: controller.signal }),
            apiFetch(`${API_URL}/messages?sync=summary`, { signal: controller.signal }),
            apiFetch(`${API_URL}/channels`, { signal: controller.signal }),
            apiFetch(`${API_URL}/announcements`, { signal: controller.signal }),
            apiFetch(`${API_URL}/ai_messages`, { signal: controller.signal }),
            apiFetch(`${API_URL}/recycle_bin`, { signal: controller.signal })
        ]);
        clearTimeout(timeoutId);

        const getJson = async (res: PromiseSettledResult<Response>) => {
            if (res.status === 'fulfilled' && res.value.ok) return await safeJson(res.value);
            return null;
        };

        const loadedProjects = await getJson(responses[0]);
        if (Array.isArray(loadedProjects)) {
            const processedProjects = loadedProjects.map((p: Project) => {
                if (!p.nodes || p.nodes.length === 0) {
                    return { ...p, nodes: JSON.parse(JSON.stringify(INITIAL_WORKFLOW)) };
                }
                return p;
            });
            setProjects(processedProjects);
            setSelectedProject(current =>
              current
                ? processedProjects.find(project => project.id === current.id) || null
                : null
            );
        }
        
        let loadedUsers = await getJson(responses[7]);
        if (Array.isArray(loadedUsers) && loadedUsers.length > 0) {
            setUsers(loadedUsers);
            const self = loadedUsers.find((user: User) =>
              user.id === authenticatedUserId
            );
            if (self) {
                setCurrentUser(previous => ({ ...self, preferences: previous.preferences }));
                if (self.lastReadMap) setChatLastReadMap(self.lastReadMap);
            }
        }
        
        const loadedClients = await getJson(responses[1]);
        if (loadedClients) setClients(loadedClients);

        const loadedEquipment = await getJson(responses[2]);
        if (loadedEquipment) setEquipment(loadedEquipment);

        const loadedSchedule = await getJson(responses[3]);
        if (loadedSchedule) setSchedule(loadedSchedule);

        const loadedDocs = await getJson(responses[4]);
        if (loadedDocs) setDocs(loadedDocs);

        const loadedArchives = await getJson(responses[5]);
        if (loadedArchives) setArchives(loadedArchives);

        const loadedProduction = await getJson(responses[6]);
        if (Array.isArray(loadedProduction)) {
            setProductionData(loadedProduction.map(normalizeProductionRecord));
        }
        
        const settingsData = await getJson(responses[8]);
        if (Array.isArray(settingsData) && settingsData.length > 0) {
            const globalSettings = settingsData.find((s: AppSettings) => s.id === 'global_config') || settingsData[0];
            setAppSettings({ ...globalSettings, id: 'global_config' }); 
        }

        const loadedPayments = await getJson(responses[9]);
        if (loadedPayments) setPaymentRecords(loadedPayments);

        const loadedApprovals = await getJson(responses[10]);
        if (loadedApprovals) setApprovals(loadedApprovals);

        const loadedWorkLogs = await getJson(responses[11]);
        if (loadedWorkLogs) setWorkLogs(loadedWorkLogs);
        
        const loadedMessages = await getJson(responses[12]);
        if (loadedMessages) acceptChat(loadedMessages);

        const loadedChannels = await getJson(responses[13]);
        if (loadedChannels) setChannels(loadedChannels);

        const loadedAnnouncements = await getJson(responses[14]);
        if (loadedAnnouncements) setAnnouncements(loadedAnnouncements);

        const loadedAiMessages = await getJson(responses[15]);
        if (Array.isArray(loadedAiMessages)) setAiMessages(loadedAiMessages);

        const loadedRecycleBin = await getJson(responses[16]);
        if (Array.isArray(loadedRecycleBin)) setRecycleBin(loadedRecycleBin);

        setConnectionStatus(responses.every(response => response.status === 'fulfilled' && response.value.ok) ? 'connected' : 'offline');
    } catch (error) {
        console.warn("Backend poll skipped, using cache.");
        setConnectionStatus('offline');
    } finally {
        setIsLoaded(true);
    }
  };

  const lastHeartbeatRef = useRef<number>(0);
  const lastViewPollRef = useRef<number>(0);
  const lastGlobalPollRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);

  const pollUpdates = async () => {
      const {
          currentUser: currentU,
          activeView: currentActiveView,
          isSettingsOpen: settingsOpen
      } = stateRef.current;
      if (
          connectionStatus !== 'connected' ||
          !isAuthenticated ||
          document.visibilityState !== 'visible' ||
          pollInFlightRef.current
      ) return;
      
      try {
          const now = Date.now();
          const pollPlan = getPollPlan({
              activeView: currentActiveView,
              isSettingsOpen: settingsOpen,
              now,
              lastViewPollAt: lastViewPollRef.current,
              lastGlobalPollAt: lastGlobalPollRef.current
          });
          if (lastGlobalPollRef.current !== pollPlan.nextGlobalPollAt) {
            for (const name of ['channels','messages','approvals']) {
              if (!pollPlan.resources.includes(name)) pollPlan.resources.push(name);
            }
          }
          lastViewPollRef.current = pollPlan.nextViewPollAt;
          lastGlobalPollRef.current = pollPlan.nextGlobalPollAt;

          if (now - lastHeartbeatRef.current > 45000) {
              lastHeartbeatRef.current = now;
              apiFetch(`${API_URL}/auth/heartbeat`, {
                  method: 'POST'
              }).catch(() => {
                  console.debug('Heartbeat sync skipped');
              });
          }

          if (pollPlan.resources.length === 0) return;
          pollInFlightRef.current = true;
          const generationAtStart = writeGeneration.current;
          const controller = new AbortController();
          const timeoutId = window.setTimeout(() => controller.abort(), 10_000);
          try {
              const responses = await Promise.allSettled(
                  pollPlan.resources.map(async resource => ({
                      resource,
                      response: await apiFetch(`${API_URL}/${resource}${resource==='messages'?'?sync=summary':''}`, {
                          signal: controller.signal
                      })
                  }))
              );

              for (const result of responses) {
                  if (result.status !== 'fulfilled') continue;
                  const { resource, response } = result.value;
                  if (!response.ok) continue;
                  const data = await safeJson(response);
                  // 写入完成后丢弃先前发出的读取，避免旧版本覆盖刚保存的页面状态。
                  if (!activeSession.current || generationAtStart !== writeGeneration.current) break;
                  if(resource==='messages'){acceptChat(data);continue;}
                  if (!Array.isArray(data)) continue;

                  switch (resource) {
                      case 'users': {
                          if (data.length === 0) break;
                          setUsers(data);
                          const self = data.find((user: User) => user.id === currentU.id);
                          if (self?.lastReadMap) setChatLastReadMap(prev=>{
                            const next = {...prev};
                            for (const [id,date] of Object.entries(self.lastReadMap)) {
                              if(typeof date==='string' && date>(prev[id]||'')) next[id]=date;
                            }
                            return next;
                          });
                          if (self && JSON.stringify(self) !== JSON.stringify(currentU)) {
                              setCurrentUser(previous => ({ ...self, preferences: previous.preferences }));
                          }
                          break;
                      }
                      case 'projects':
                          setProjects(data);
                          setSelectedProject(current =>
                              current
                                  ? data.find(project => project.id === current.id) || null
                                  : null
                          );
                          break;
                      case 'clients': setClients(data); break;
                      case 'equipment': setEquipment(data); break;
                      case 'schedule': setSchedule(data); break;
                      case 'docs': setDocs(data); break;
                      case 'archives': setArchives(data); break;
                      case 'production':
                          setProductionData(data.map(normalizeProductionRecord));
                          break;
                      case 'settings': {
                          const globalSettings = data.find(
                              (setting: AppSettings) => setting.id === 'global_config'
                          ) || data[0];
                          if (globalSettings) {
                              setAppSettings({ ...globalSettings, id: 'global_config' });
                          }
                          break;
                      }
                      case 'payments': setPaymentRecords(data); break;
                      case 'approvals': setApprovals(data); break;
                      case 'worklogs': setWorkLogs(data); break;

                      case 'channels': setChannels(data); break;
                      case 'announcements': setAnnouncements(data); break;
                      case 'ai_messages': setAiMessages(data); break;
                      case 'recycle_bin': setRecycleBin(data); break;
                  }
              }
          } finally {
              window.clearTimeout(timeoutId);
              pollInFlightRef.current = false;
          }
      } catch (error) {
          if ((error as Error).name !== 'AbortError') {
              console.debug('Incremental sync skipped');
          }
      }
  };

  // ==================================================================================
  // 6. EVENT HANDLERS
  // ==================================================================================

  const handleUpdateProject = async (updatedProject: Project) => {
      try { 
          const response = await syncToBackend('projects', 'PUT', updatedProject, updatedProject.id);
          const saved = await response.json() as Project;
          setProjects(previous => previous.map(project => project.id === saved.id ? saved : project));
          setSelectedProject(current => current?.id === saved.id ? saved : current);
          notify('项目更新成功', 'success'); 
          return true;
      } catch (e) {
          rollbackAfterSyncFailure('项目保存失败或已被他人更新，请核对最新资料');
          return false;
      }
  };
  
  const handleAddProject = async (projectPart: Partial<Project>) => {
      const projectDraft: Partial<Project> = {
          ...projectPart,
          id: undefined,
          code: undefined,
          status: projectPart.status || 'Pending',
          progress: projectPart.progress || 0,
          nodes: JSON.parse(JSON.stringify(INITIAL_WORKFLOW)),
          createdAt: undefined
      };
      try { 
          const response = await syncToBackend('projects', 'POST', projectDraft);
          const savedProject = await response.json() as Project;
          setProjects(prev => [...prev, savedProject]);
          notify('项目创建成功', 'success'); 
          return true;
      } catch (error) {
          const status = (error as Error & { status?: number })?.status;
          rollbackAfterSyncFailure(
            status === 409
              ? '工程编号已存在，请修改内部管控编号后重试'
              : '创建失败，已恢复服务器最新数据'
          );
          return false;
      }
  };

  const handleDeleteProject = async (projectId: string) => {
      const proj = projects.find(p => p.id === projectId);
      if (!proj) return;
      handleProtectedDelete(proj, 'projects', proj.name, async (id) => {
          setProjects(prev => prev.filter(p => p.id !== id));
          try { 
              await syncToBackend('projects', 'DELETE', {}, id);
              notify('项目已移至回收站', 'info'); 
              fetchData();
          } catch (e) { rollbackAfterSyncFailure('项目删除失败，已恢复服务器最新数据'); }
      });
  };

  const handleUpdateWorkflowNode = async (updatedNode: WorkflowNode) => {
      if(!selectedProject) return false;
      const newNodes = selectedProject.nodes.map(n => n.id === updatedNode.id ? updatedNode : n);
      const completedCount = newNodes.filter(n => n.status === 'COMPLETED').length;
      const totalCount = newNodes.length;
      const newProgress = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
      return handleUpdateProject({ ...selectedProject, nodes: newNodes, progress: newProgress });
  };

  const handleAddUser = async (user: User) => {
      try {
          const response = await syncToBackend('users', 'POST', user);
          const savedUser = await response.json() as User;
          setUsers(prev => [...prev, savedUser]);
          notify('用户创建成功', 'success');
          return true;
      } catch (e) {
          rollbackAfterSyncFailure('创建失败，已恢复服务器最新数据');
          return false;
      }
  };

  const handleUpdateUser = async (user: User) => {
      try {
          const response = await syncToBackend('users', 'PUT', user, user.id);
          const savedUser = await response.json() as User;
          setUsers(prev => prev.map(existing => existing.id === user.id ? savedUser : existing));
          if (currentUser.id === user.id) setCurrentUser(savedUser);
          notify('用户资料已更新', 'success');
          return true;
      } catch (e) {
          rollbackAfterSyncFailure('用户资料更新失败，已恢复服务器最新数据');
          return false;
      }
  };

  const handleDeleteUser = async (userId: string) => {
      const name = users.find(u=>u.id===userId)?.nickname;
      const owned = projects.filter(p=>Object.prototype.hasOwnProperty.call(p,'managerId')?p.managerId===userId:!!name && p.manager===name).length;
      const reviewing = approvals.filter(a=>a.status==='Pending' && (a.applicantId===userId || a.approverIds?.includes(userId))).length;
      const groups = channels.filter(c=>c.type==='Group' && c.creatorId===userId).length;
      if (owned || reviewing || groups) return alert(`注销前请先交接 ${owned} 个工程、${reviewing} 项在审申请和 ${groups} 个群组。`);
      if (currentUser.id === userId) return alert("不能注销当前账户");
      try { 
          await syncToBackend('users', 'DELETE', {}, userId); 
          setUsers(prev => prev.filter(u => u.id !== userId));
          notify('用户已注销', 'success'); 
          fetchData(); 
      } catch (e) { rollbackAfterSyncFailure(e instanceof Error && (e as {status?:number}).status === 409 ? e.message : '注销失败，已恢复服务器最新数据'); }
  };

  const handleAddClient = (client: Client) => {
      setClients(p => [...p, client]);
      return syncToBackendOrRollback('clients', 'POST', client, undefined, '客户创建失败，已恢复服务器最新数据');
  };
  
  const handleUpdateClient = (client: Client) => {
      setClients(p => p.map(c => c.id === client.id ? client : c));
      return syncToBackendOrRollback('clients', 'PUT', client, client.id, '客户更新失败，已恢复服务器最新数据');
  };
  
  const handleDeleteClient = (id: string) => {
      const client = clients.find(c => c.id === id);
      if (!client) return;
      handleProtectedDelete(client, 'clients', client.companyName, (id) => {
          setClients(p => p.filter(c => c.id !== id));
          void syncToBackendOrRollback('clients', 'DELETE', {}, id, '客户删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleAddContact = (clientId: string, contact: Contact) => {
      const client = clients.find(c => c.id === clientId);
      if (!client) return Promise.resolve(false);
      return handleUpdateClient({ ...client, contacts: [...client.contacts, contact] });
  };

  const handleAddEquipment = (eq: Equipment) => {
      const newEq = { ...eq, createdAt: new Date().toISOString() };
      setEquipment(p => [...p, newEq]);
      void syncToBackendOrRollback('equipment', 'POST', newEq, undefined, '设备创建失败，已恢复服务器最新数据');
  };

  const handleUpdateEquipment = (eq: Equipment) => {
      setEquipment(p => p.map(e => e.id === eq.id ? eq : e));
      void syncToBackendOrRollback('equipment', 'PUT', eq, eq.id, '设备更新失败，已恢复服务器最新数据');
  };

  const handleDeleteEquipment = (id: string) => {
      const eq = equipment.find(e => e.id === id);
      if (!eq) return;
      handleProtectedDelete(eq, 'equipment', eq.name, (id) => {
          setEquipment(p => p.filter(e => e.id !== id));
          void syncToBackendOrRollback('equipment', 'DELETE', {}, id, '设备删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleAddArchive = async (archive: ArchiveItem) => {
      const newArc = { ...archive, createdAt: new Date().toISOString() };
      const saved = await syncToBackendOrRollback(
          'archives',
          'POST',
          newArc,
          undefined,
          '档案创建失败，已恢复服务器最新数据'
      );
      if (saved) setArchives(p => [...p, newArc]);
      return saved;
  };

  const handleAddArchives = async (newArchives: ArchiveItem[]) => {
      if (newArchives.length === 0) return true;
      try {
          const response = await apiFetch(`${API_URL}/archives/batch`, {
              method: 'POST',
              json: newArchives.map(archive => ({
                  ...archive,
                  createdAt: archive.createdAt || new Date().toISOString()
              }))
          });
          if (!response.ok) {
              const error = await response.json().catch(() => ({}));
              throw new Error(error?.error || '档案批量保存失败');
          }
          const savedArchives = await response.json() as ArchiveItem[];
          setArchives(previous => [...previous, ...savedArchives]);
          return true;
      } catch (error) {
          notify(
              error instanceof Error ? error.message : '档案批量保存失败',
              'error',
              undefined,
              'System'
          );
          fetchData();
          return false;
      }
  };

  const handleRenameArchive = async (id: string, title: string) => {
      try {
          const response = await apiFetch(`${API_URL}/archives/${encodeURIComponent(id)}/name`, {
              method: 'PATCH',
              json: { title, revision: archives.find(archive => archive.id === id)?.revision ?? 0 }
          });
          if (!response.ok) {
              const error = await response.json().catch(() => ({}));
              throw new Error(error?.error || '文件名称修改失败');
          }
          const savedArchive = await response.json() as ArchiveItem;
          setArchives(prev => prev.map(archive => archive.id === id ? savedArchive : archive));
          notify('文件名称已修改', 'success');
          return savedArchive;
      } catch (error) {
          notify(
              error instanceof Error ? error.message : '文件名称修改失败',
              'error',
              undefined,
              'System'
          );
          return null;
      }
  };

  const handleAddWorkflowAttachment = async (projectId: string, nodeId: string, attachment: Attachment) => {
      const response = await syncToBackend('archives/workflow', 'POST', { projectId, nodeId, attachment });
      const { project, archive } = await response.json() as { project: Project; archive: ArchiveItem };
      setProjects(previous => previous.map(item => item.id === project.id ? project : item));
      setSelectedProject(current => current?.id === project.id ? project : current);
      setArchives(previous => previous.some(item => item.id === archive.id)
          ? previous.map(item => item.id === archive.id ? archive : item) : [...previous, archive]);
  };

  async function executeArchiveDeletion(
      requestedId: string,
      context?: {
        projectId: string;
        nodeId: string;
        attachment: Attachment;
      },
      allowMissing = false
  ) {
      const contextualAttachment = context?.attachment;
      const arc = archives.find(item =>
        item.id === requestedId ||
        Boolean(
          contextualAttachment?.url &&
          item.url === contextualAttachment.url &&
          (!context?.projectId || item.projectId === context.projectId)
        )
      );
      const containingProject = context?.projectId
        ? projects.find(project => project.id === context.projectId)
        : projects.find(project => project.nodes.some(node =>
          node.attachments.some(attachment =>
            attachment.id === requestedId ||
            Boolean(contextualAttachment?.url && attachment.url === contextualAttachment.url)
          )
        ));
      const fallbackAttachment = contextualAttachment || containingProject?.nodes
        .flatMap(node => node.attachments)
        .find(attachment => attachment.id === requestedId);

      if (!arc && !fallbackAttachment) {
          if (allowMissing) {
              await syncToBackend('archives', 'DELETE', {}, requestedId);
              return true;
          }
          return false;
      }

      const archiveId = arc?.id;
      const targetUrl = arc?.url || fallbackAttachment?.url;
      const targetProjectId = context?.projectId || arc?.projectId ||
        containingProject?.id;
      const changedProjects = projects.map(project => {
        if (archiveId || project.id !== targetProjectId) return project;
        let changed = false;
        const nodes = project.nodes.map(node => {
          let nodeChanged = false;
          const attachments = node.attachments.filter(attachment => {
            const matches = attachment.id === requestedId ||
              Boolean(targetUrl && attachment.url === targetUrl);
            if (matches) {
              changed = true;
              nodeChanged = true;
            }
            return !matches;
          });
          return nodeChanged ? { ...node, attachments } : node;
        });
        return changed ? { ...project, nodes } : project;
      });
      const projectsToSave = changedProjects.filter((project, index) =>
        project !== projects[index]
      );

      if (archiveId) {
          await syncToBackend('archives', 'DELETE', {}, archiveId);
      } else if (allowMissing) {
          await syncToBackend('archives', 'DELETE', {}, requestedId);
      }
      if (archiveId) {
        await fetchData();
      } else {
        const saved = await Promise.all(projectsToSave.map(async project => {
          const response = await syncToBackend('projects', 'PUT', project, project.id);
          return await response.json() as Project;
        }));
        const byId = new Map(saved.map(project => [project.id, project]));
        setProjects(previous => previous.map(project => byId.get(project.id) || project));
        setSelectedProject(current => current && (byId.get(current.id) || current));
      }
      return true;
  }

  const handleDeleteArchive = (
      requestedId: string,
      context?: {
        projectId: string;
        nodeId: string;
        attachment: Attachment;
      }
  ) => {
      const contextualAttachment = context?.attachment;
      const arc = archives.find(item =>
        item.id === requestedId ||
        Boolean(
          contextualAttachment?.url &&
          item.url === contextualAttachment.url &&
          (!context?.projectId || item.projectId === context.projectId)
        )
      );
      const containingProject = projects.find(project =>
        project.id === context?.projectId ||
        project.nodes.some(node =>
          node.attachments.some(attachment =>
            attachment.id === requestedId ||
            Boolean(contextualAttachment?.url && attachment.url === contextualAttachment.url)
          )
        )
      );
      const fallbackAttachment = contextualAttachment || containingProject?.nodes
        .flatMap(node => node.attachments)
        .find(attachment => attachment.id === requestedId);

      if (!arc && !fallbackAttachment) {
          notify('附件不存在或已经删除，请刷新后重试', 'error', undefined, 'System');
          void fetchData();
          return;
      }

      const protectedItem = arc || {
          id: requestedId,
          title: fallbackAttachment?.name || '流程附件',
          manager: containingProject?.manager,
          uploadDate: fallbackAttachment?.uploadDate
      };
      const displayName = arc?.title || fallbackAttachment?.name || '流程附件';

      void handleProtectedDelete(protectedItem, 'archives', displayName, async () => {
          try {
              await executeArchiveDeletion(requestedId, context);
              notify(
                arc?.id ? '档案已移至回收站' : '历史流程附件已删除',
                'info'
              );
              void fetchData();
          } catch {
              rollbackAfterSyncFailure('附件删除失败，已恢复服务器最新数据');
          }
      });
  };

  const handleAddDoc = (doc: DocItem) => {
      const newDoc = { ...doc, createdAt: new Date().toISOString() };
      setDocs(p => [...p, newDoc]);
      void syncToBackendOrRollback('docs', 'POST', newDoc, undefined, '文档创建失败，已恢复服务器最新数据');
  };

  const handleUpdateDoc = (doc: DocItem) => {
      setDocs(p => p.map(d => d.id === doc.id ? doc : d));
      void syncToBackendOrRollback('docs', 'PUT', doc, doc.id, '文档更新失败，已恢复服务器最新数据');
  };

  const handleDeleteDoc = (id: string) => {
      const doc = docs.find(d => d.id === id);
      if (!doc) return;
      handleProtectedDelete(doc, 'docs', doc.title, (id) => {
          setDocs(p => p.filter(d => d.id !== id));
          void syncToBackendOrRollback('docs', 'DELETE', {}, id, '文档删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleAddScheduleItem = (item: ScheduleItem) => {
      const newItem = { ...item, createdAt: new Date().toISOString(), userId: currentUser.id };
      setSchedule(p => [...p, newItem]);
      return syncToBackendOrRollback('schedule', 'POST', newItem, undefined, '日程创建失败，已恢复服务器最新数据');
  };

  const handleCompleteScheduleItem = (id: string) => {
      const item = schedule.find(s => s.id === id);
      if (!item) return;
      const updated = { ...item, isCompleted: true };
      setSchedule(p => p.map(s => s.id === id ? updated : s));
      void syncToBackendOrRollback('schedule', 'PUT', updated, id, '日程更新失败，已恢复服务器最新数据');
  };

  const handleDeleteScheduleItem = (id: string) => {
      const item = schedule.find(s => s.id === id);
      if (!item) return;
      handleProtectedDelete(item, 'schedule', item.title, (id) => {
          setSchedule(p => p.filter(s => s.id !== id));
          void syncToBackendOrRollback('schedule', 'DELETE', {}, id, '日程删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleUpdateProduction = async (projProd: ProjectProduction) => {
      const normalized = normalizeProductionRecord(projProd);
      const request = getProductionWriteRequest(productionData, normalized);
      try {
        const response = await syncToBackend('production', request.method, normalized, request.id);
        const saved = normalizeProductionRecord(await response.json());
        setProductionData(previous => previous.some(item => item.id === saved.id)
          ? previous.map(item => item.id === saved.id ? saved : item) : [...previous, saved]);
        return true;
      } catch {
        rollbackAfterSyncFailure('生产清单保存失败或已被他人更新，请核对最新数据');
        return false;
      }
  };

  const handleDeleteProduction = (projectId: string) => {
      const prod = productionData.find(p => p.projectId === projectId);
      if (!prod) return;
      handleProtectedDelete(prod, 'production', prod.projectName, (id) => {
          setProductionData(prev => prev.filter(p => p.id !== id));
          void syncToBackendOrRollback('production', 'DELETE', {}, id, '生产数据删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleAddApproval = async (approval: Approval) => {
      try {
          const response = await syncToBackend('approvals', 'POST', approval);
          const savedApproval = await response.json() as Approval;
          setApprovals(previous => [...previous, savedApproval]);
          return true;
      } catch {
          rollbackAfterSyncFailure('审批创建失败，已恢复服务器最新数据');
          return false;
      }
  };

  const handleUpdateApproval = async (approval: Approval) => {
      try {
          const response = await syncToBackend(
            'approvals',
            'PUT',
            approval,
            approval.id
          );
          const savedApproval = await response.json() as Approval;
          if (savedApproval.actionExecutionStatus === 'Completed') void fetchData();
          setApprovals(previous => previous.map(item =>
            item.id === savedApproval.id ? savedApproval : item
          ));
          return true;
      } catch (error) {
          const conflict = (error as { status?: number })?.status === 409;
          rollbackAfterSyncFailure(conflict ? '审批已有更新，请重新打开后核对意见' : '审批更新失败，正在重新读取数据');
          return false;
      }
  };

  const onDeleteApproval = (id: string) => {
      setApprovals(p => p.filter(a => a.id !== id));
      void syncToBackendOrRollback('approvals', 'DELETE', {}, id, '审批删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
  };

  const registerReceipt = async (id:string,input:object)=>{
    try {
      const saved=await apiJson<PaymentRecord>(API_URL+'/payments/'+encodeURIComponent(id)+'/receipts',{method:'POST',json:input});
      writeGeneration.current++;
      setPaymentRecords(prev=>prev.map(p=>p.id===id ? saved : p));
    } catch(error){
      if((error as {status?:number}).status===409) void fetchData();
      throw error;
    }
  };

  const remindApproval = async (approval:Approval)=>{
    const updated=await apiJson<Approval>(API_URL+'/approvals/'+encodeURIComponent(approval.id)+'/remind',
      {method:'POST',json:{revision:approval.revision??0}});
    writeGeneration.current++;
    setApprovals(prev=>prev.map(a=>a.id===updated.id?updated:a));
    return updated;
  };

  const savePayment = async (payment: PaymentRecord, method: 'POST' | 'PUT') => {
      try {
          const response = await syncToBackend('payments', method, payment, method === 'PUT' ? payment.id : undefined);
          const saved = await response.json() as PaymentRecord;
          setPaymentRecords(previous => previous.some(item => item.id === saved.id)
              ? previous.map(item => item.id === saved.id ? saved : item) : [...previous, saved]);
          return true;
      } catch (error) {
          rollbackAfterSyncFailure(error instanceof Error ? error.message : '回款保存失败，请重试');
          return false;
      }
  };

  const handleDeletePayment = (id: string) => {
      const pay = paymentRecords.find(p => p.id === id);
      if (!pay) return;
      handleProtectedDelete(pay, 'payments', pay.projectName, (id) => {
          setPaymentRecords(p => p.filter(pr => pr.id !== id));
          void syncToBackendOrRollback('payments', 'DELETE', {}, id, '回款记录删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleAddWorkLog = (log: WorkLogEntry) => {
      setWorkLogs(p => [...p, log]);
      return syncToBackendOrRollback('worklogs', 'POST', log, undefined, '工作记录创建失败，已恢复服务器最新数据');
  };

  const handleUpdateWorkLog = (log: WorkLogEntry) => {
      setWorkLogs(p => p.map(l => l.id === log.id ? log : l));
      return syncToBackendOrRollback('worklogs', 'PUT', log, log.id, '工作记录更新失败，已恢复服务器最新数据');
  };

  const handleDeleteWorkLog = (id: string) => {
      const log = workLogs.find(l => l.id === id);
      if (!log) return;
      handleProtectedDelete(log, 'worklogs', `${log.userName} ${log.date} 工时`, (id) => {
          setWorkLogs(p => p.filter(l => l.id !== id));
          void syncToBackendOrRollback('worklogs', 'DELETE', {}, id, '工作记录删除失败，已恢复服务器最新数据').then((ok) => { if (ok) fetchData(); });
      });
  };

  const handleSendMessage = async (msg: ChatMessage) => {
      try {
          const response = await syncToBackend('messages','POST',msg);
          const saved = await response.json() as ChatMessage;
          if(!chatSummary) setMessages(prev => prev.some(m=>m.id===saved.id) ? prev : [...prev,saved]);
          return saved;
      } catch {
          // 服务端可能已落库但未收到响应。重试时仍用原消息 ID。
          return false;
      }
  };

  const handleDeleteMessage = (id: string) => {
      setMessages(p => p.filter(m => m.id !== id));
      return syncToBackendOrRollback('messages', 'DELETE', {}, id, '消息删除失败，已恢复服务器最新数据');
  };

  const handleAddChannel = async (ch: ChatChannel) => {
      try {
        const saved = await (await syncToBackend('channels','POST',ch)).json() as ChatChannel;
        setChannels(p=>p.some(c=>c.id===saved.id) ? p : [...p,saved]);
        return saved.id;
      } catch {
        notify('会话创建失败，请重试','error');
        return null;
      }
  };

  const handleUpdateChannel = (ch: ChatChannel) => {
      setChannels(p => p.map(c => c.id === ch.id ? ch : c));
      void syncToBackendOrRollback('channels', 'PUT', ch, ch.id, '频道更新失败，已恢复服务器最新数据');
  };

  const handleDeleteChannel = (id: string) => {
      setChannels(p => p.filter(c => c.id !== id));
      void syncToBackendOrRollback('channels', 'DELETE', {}, id, '频道删除失败，已恢复服务器最新数据');
  };

  const handleAddAnnouncement = (ann: ChatAnnouncement) => {
      setAnnouncements(p => [...p, ann]);
      void syncToBackendOrRollback('announcements', 'POST', ann, undefined, '公告发布失败，已恢复服务器最新数据');
      setSessionAnnouncementsRead(false);
  };

  const handleUpdateAnnouncement = (ann: ChatAnnouncement) => {
      setAnnouncements(p => p.map(a => a.id === ann.id ? ann : a));
      void syncToBackendOrRollback('announcements', 'PUT', ann, ann.id, '公告更新失败，已恢复服务器最新数据');
  };

  const handleDeleteAnnouncement = (id: string) => {
      setAnnouncements(p => p.filter(a => a.id !== id));
      void syncToBackendOrRollback('announcements', 'DELETE', {}, id, '公告删除失败，已恢复服务器最新数据');
  };

  const handleRestoreRecycleItem = async (id: string) => {
      try {
          await apiJson(`${API_URL}/recycle_bin/restore/${id}`, {
              method: 'POST'
          });
          notify('数据已成功恢复', 'success');
          fetchData();
      } catch (e) { notify('恢复失败', 'error'); }
  };

  const handlePermanentDeleteRecycleItem = async (id: string) => {
      try {
          await apiJson(`${API_URL}/recycle_bin/${id}`, {
              method: 'DELETE'
          });
          notify('数据已永久删除', 'info');
          fetchData();
      } catch (e) { notify('删除失败', 'error'); }
  };

  const handleEmptyRecycleBin = async () => {
      if (!window.confirm("确定要彻底清空回收站吗？")) return;
      try {
          await apiJson(`${API_URL}/recycle_bin/empty/all`, {
              method: 'DELETE'
          });
          notify('回收站已清空', 'success');
          fetchData();
      } catch (e) { notify('清空失败', 'error'); }
  };

  const handleSendAiMessage = (msg: any) => {
      const msgWithUser = { ...msg, userId: currentUser.id };
      setAiMessages(prev => [...prev, msgWithUser]);
      void syncToBackendOrRollback('ai_messages', 'POST', msgWithUser, undefined, 'AI 会话保存失败，已恢复服务器最新数据');
  };

  const handleDeleteAiMessage = (id: string) => {
      setAiMessages(prev => prev.filter(m => m.id !== id));
      void syncToBackendOrRollback('ai_messages', 'DELETE', {}, id, 'AI 会话删除失败，已恢复服务器最新数据');
  };

  const handleClearAiHistory = async () => {
      const myMsgs = aiMessages.filter(m => m.userId === currentUser.id);
      for (const msg of myMsgs) {
          await syncToBackend('ai_messages', 'DELETE', {}, msg.id);
      }
      setAiMessages(prev => prev.filter(m => m.userId !== currentUser.id));
  };

  const lastSentRead = useRef(new Map<string,string>());
  const handleMarkChatRead = useCallback((channelId: string, through: string) => {
      if ((lastSentRead.current.get(channelId) || '') >= through) return;
      lastSentRead.current.set(channelId,through);
      void apiJson(`${API_URL}/auth/me`, {
          method:'PATCH', json:{lastReadMap:{[channelId]:through}}
      }).then(()=>{
          setChatLastReadMap(prev => (prev[channelId] || '') >= through ? prev : {...prev,[channelId]:through});
      }).catch(()=>{
          if (lastSentRead.current.get(channelId)===through) lastSentRead.current.delete(channelId);
          notify('聊天已读状态同步失败','error');
      });
  }, []);

  const handleSaveSettings = async (newSettings: AppSettings) => {
    setAppSettings(newSettings);
    try {
        await syncToBackend('settings', 'PUT', newSettings, 'global_config');
        notify('系统设置已同步', 'success');
    } catch (e) { rollbackAfterSyncFailure('设置同步失败，已恢复服务器最新数据'); }
  };

  const handleSaveUserPrefs = async (newPrefs: UserPreferences) => {
      try {
          const { user } = await apiJson<{ user: User }>(`${API_URL}/auth/me`, {
              method: 'PATCH',
              json: { preferences: newPrefs }
          });
          setUserPrefs({ ...INITIAL_USER_PREFS, ...user.preferences });
          setCurrentUser(user);
          localStorage.removeItem(`ierp_prefs_${currentUser.id}`);
          notify('偏好设置已同步', 'success');
      } catch { notify('偏好设置保存失败，请重试', 'error'); }
  };

  const handleLogout = async () => {
    try {
      const response = await apiFetch(`${API_URL}/auth/logout`, { method: 'POST' });
      if (!response.ok && response.status !== 401) throw new Error('Logout failed');
    } catch {
      notify('退出失败，请检查连接后再试', 'error');
      return;
    }
    activeSession.current = false;
    window.location.reload();
    setIsAuthenticated(false);
    setCurrentUser(INITIAL_USERS[0]);
    setConnectionStatus('offline');
    notify('已退出', 'info');
  };

  // iOS 键盘会改变可视区域，保留输入框所在的滚动容器。
  useEffect(() => {
    const viewport=window.visualViewport;
    if(!viewport) return;
    const update=()=>{
      const style=document.documentElement.style;
      style.setProperty('--workspace-height', viewport.height+'px');
      style.setProperty('--workspace-top', viewport.offsetTop+'px');
      document.documentElement.classList.toggle('keyboard-open',window.innerHeight-viewport.height>120);
    };
    update();
    viewport.addEventListener('resize',update);
    viewport.addEventListener('scroll',update);
    return ()=>{viewport.removeEventListener('resize',update);viewport.removeEventListener('scroll',update);};
  },[]);
  const handleNavigate = (view: string, context: NavigationContext = {}) => {
    if (view === 'projects') {
      setSelectedProject(context.projectId ? projects.find(project => project.id === context.projectId) || null : null);
      setHomeReturnDrilldown(context.returnToHomeDrilldown || null);
    } else if (view === 'home') {
      setSelectedProject(null);
    }

    const productionTarget = context.productionProjectId || context.projectId || null;
    const paymentProjectId = context.paymentProjectId || context.projectId;
    const paymentTarget = context.paymentId || paymentProjectId ? { paymentId: context.paymentId, projectId: paymentProjectId } : null;
    setTargetApprovalId(view === 'approvals' ? context.approvalId : undefined);
    setTargetProductionProjectId(view === 'production' ? productionTarget : null);
    setTargetPaymentFocus(view === 'payments' ? paymentTarget : null);
    if (view !== 'chat') setActiveChannelId('');
    lastViewPollRef.current = 0;
    setActiveView(view);
    if (window.innerWidth < 768) setSidebarOpen(false);
  };

  const chatUnreadCount = useMemo(() => {
      if (!isAuthenticated) return 0;
      const visible = new Set(channels.map(c=>c.id));
      if(chatSummary) return chatSummary.channels.reduce((sum,c)=>
        sum+(visible.has(c.id) && c.latest>(chatLastReadMap[c.id]||'') ? c.unread : 0),0);
      return messages.filter(m=>visible.has(m.channelId) && m.userId!==currentUser.id &&
        m.timestamp>(chatLastReadMap[m.channelId] || '')).length;
  }, [messages, channels, chatLastReadMap, currentUser.id, isAuthenticated,chatSummary]);

  const pendingApprovalCount = useMemo(() => {
    if (!isAuthenticated) return 0;
    return approvals.filter(a => pendingApprovalIds(a).includes(currentUser.id)).length;
  }, [approvals, currentUser.id, isAuthenticated]);

  if (!isLoaded) {
      return (
          <div className="min-h-[100dvh] flex items-center justify-center bg-slate-100">
              <div className="text-sm font-black text-slate-400">正在验证会话...</div>
          </div>
      );
  }

  if (!isAuthenticated) {
      return (
          <Login 
              onLogin={(u) => { 
                  activeSession.current = true;
                  setUserPrefs({ ...INITIAL_USER_PREFS, ...u.preferences });
                  setCurrentUser(u); 
                  setIsAuthenticated(true); 
                  setConnectionStatus('connecting');
                  fetchData(u.id);
              }} 
              appName={appSettings?.appName} 
              logoUrl={displayLogoUrl}
          />
      );
  }

  return (
    <div className="erp-workspace flex min-h-[100dvh] bg-slate-200 dark:bg-slate-950 font-sans text-slate-900 dark:text-slate-100 transition-colors fixed inset-0">
      <NotificationToast notifications={notifications} onDismiss={dismissToast} />
      <Sidebar 
          activeView={activeView} 
          onNavigate={handleNavigate} 
          isOpen={sidebarOpen} 
          onClose={() => setSidebarOpen(false)} 
          isCollapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed(prev => !prev)}
          currentUser={currentUser} 
          settings={displaySettings}
          onOpenSettings={() => { setSidebarOpen(false); setIsSettingsOpen(true); }}
          onOpenUserPrefs={() => setIsUserPrefsOpen(true)} 
          onLogout={handleLogout} 
          chatUnreadCount={chatUnreadCount} 
          pendingApprovalCount={pendingApprovalCount}
      />
      <div className="erp-pane flex-1 min-w-0 flex flex-col h-[100dvh] overflow-hidden">
        <Header 
            onMenuToggle={() => setSidebarOpen(!sidebarOpen)} 
            currentUser={currentUser} 
            allUsers={users} 
            onSwitchUser={() => {}} 
            settings={displaySettings}
            notifications={notifications} 
            onMarkAllRead={markAllNotificationsAsRead} 
            onDeleteNotification={handleDeleteNotification} 
            onLogout={handleLogout} 
            connectionStatus={connectionStatus} 
            theme={theme} 
            toggleTheme={() => setTheme(prev => prev === 'light' ? 'dark' : 'light')} 
            onOpenUserPrefs={() => setIsUserPrefsOpen(true)} 
            userPrefs={userPrefs} 
        />
        <main data-page={activeView} className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${activeView === 'chat' ? 'p-0' : 'p-4 md:p-8'}`}>
          <Suspense fallback={<div className="p-8 text-sm font-black text-slate-400">正在加载模块...</div>}>
            {activeView === 'home' && (
              <HomeDashboard
                projects={projects}
                schedule={schedule}
                paymentRecords={paymentRecords}
                productionData={productionData}
                approvals={approvals}
                archives={archives}
                workLogs={workLogs}
                messageDays={chatSummary?.days} messages={messages}
                channels={channels}
                announcements={announcements}
                currentUser={currentUser}
                users={users}
                chatUnreadCount={chatUnreadCount}
                pendingApprovalCount={pendingApprovalCount}
                onNavigate={handleNavigate}
                restoreDrilldown={homeReturnDrilldown}
                onRestoreDrilldownConsumed={() => setHomeReturnDrilldown(null)}
              />
            )}
            {activeView === 'projects' && (selectedProject ? 
                <ProjectWorkflow project={selectedProject} nodes={selectedProject.nodes} onUpdateNode={handleUpdateWorkflowNode} onAddWorkflowAttachment={handleAddWorkflowAttachment} onUpdateProject={handleUpdateProject} onBack={() => { if (homeReturnDrilldown) { setSelectedProject(null); setActiveView('home'); } else { setSelectedProject(null); } }} backLabel={homeReturnDrilldown ? '返回首页明细' : '返回项目台账'} onAddArchive={handleAddArchive} onAddArchives={handleAddArchives} onDeleteArchive={handleDeleteArchive} archives={archives.filter(a => a.projectId === selectedProject.id)} currentUser={currentUser} users={users}/> :
                <ProjectList projects={projects} users={users} clients={clients} onSelectProject={setSelectedProject} onAddUser={handleAddUser} onDeleteUser={handleDeleteUser} onAddProject={handleAddProject} onUpdateProject={handleUpdateProject} onDeleteProject={handleDeleteProject} currentUser={currentUser}/>
            )}
            {activeView === 'production' && <ProductionProgress projects={projects} productionData={productionData} onUpdateProject={handleUpdateProduction} onDeleteProjectProduction={handleDeleteProduction} currentUser={currentUser} initialProjectId={targetProductionProjectId} />}
            {activeView === 'approvals' && <ApprovalManager onRemind={remindApproval} initialApprovalId={targetApprovalId} approvals={approvals} users={users} currentUser={currentUser} onAddApproval={handleAddApproval} onUpdateApproval={handleUpdateApproval} onDeleteApproval={onDeleteApproval} />}
            {activeView === 'payments' && <PaymentDashboard onReceipt={registerReceipt} payments={paymentRecords} projects={projects} users={users} clients={clients} archives={archives} onAddPayment={payment => savePayment(payment, 'POST')} onUpdatePayment={payment => savePayment(payment, 'PUT')} onDeletePayment={handleDeletePayment} currentUser={currentUser} focusTarget={targetPaymentFocus} />}
            {activeView === 'schedule' && <DailySchedule schedule={schedule} projects={projects} users={users} onCompleteItem={handleCompleteScheduleItem} onDeleteItem={handleDeleteScheduleItem} onAddItem={handleAddScheduleItem} currentUser={currentUser} onDeleteUser={handleDeleteUser}/>}
            {/* Fix: Changed handleUpdateLog to handleUpdateWorkLog to match defined function name */}
            {activeView === 'worklogs' && <WorkLogManager logs={workLogs} users={users} currentUser={currentUser} onAddLog={handleAddWorkLog} onUpdateLog={handleUpdateWorkLog} onDeleteLog={handleDeleteWorkLog} />}
            {activeView === 'chat' && <TeamChat summary={chatSummary} drafts={drafts} setDrafts={setDrafts} currentUser={currentUser} messages={messages} channels={channels} projects={projects} users={users} onSendMessage={handleSendMessage} onDeleteMessage={handleDeleteMessage} onAddChannel={handleAddChannel} onUpdateChannel={handleUpdateChannel} lastReadMap={chatLastReadMap} onMarkRead={handleMarkChatRead} onDeleteChannel={handleDeleteChannel} activeChannelId={activeChannelId} onChannelSelect={setActiveChannelId} announcements={announcements} onAddAnnouncement={handleAddAnnouncement} onUpdateAnnouncement={handleUpdateAnnouncement} onDeleteAnnouncement={handleDeleteAnnouncement}/>}
            {activeView === 'email' && <EmailClient currentUser={currentUser} draft={mailDraft} setDraft={setMailDraft} isSending={sendingMail} setIsSending={setSendingMail} />}
            {activeView === 'archives' && <EngineeringArchives archives={archives.filter(item => item.category !== 'Media')} projects={projects} onAddArchive={handleAddArchive} onDeleteArchive={handleDeleteArchive} onRenameArchive={handleRenameArchive} currentUser={currentUser} />}
            {activeView === 'clients' && <ClientManager clients={clients} onAddClient={handleAddClient} onUpdateClient={handleUpdateClient} onAddContact={handleAddContact} onDeleteClient={handleDeleteClient} currentUser={currentUser} />}
            {activeView === 'equipment' && <EquipmentLibrary equipmentList={equipment} onAddEquipment={handleAddEquipment} onUpdateEquipment={handleUpdateEquipment} onDeleteEquipment={handleDeleteEquipment} currentUser={currentUser} />}
            {activeView === 'docs' && <Documentation docs={docs} onAddDoc={handleAddDoc} onUpdateDoc={handleUpdateDoc} onDeleteDoc={handleDeleteDoc} currentUser={currentUser} />}
            {activeView === 'ai_center' && <AICenter currentUser={currentUser} messages={aiMessages.filter(m => m.userId === currentUser.id)} onSendMessage={handleSendAiMessage} onDeleteMessage={handleDeleteAiMessage} onClearHistory={handleClearAiHistory} />}
            {activeView === 'users' && <UserManager users={users} currentUser={currentUser} onAddUser={handleAddUser} onUpdateUser={handleUpdateUser} onDeleteUser={handleDeleteUser} />}
            {activeView === 'recycle_bin' && <RecycleBin items={recycleBin} currentUser={currentUser} onRestore={handleRestoreRecycleItem} onPermanentDelete={handlePermanentDeleteRecycleItem} onEmpty={handleEmptyRecycleBin} />}
          </Suspense>
        </main>
        {!(activeView==='chat' && activeChannelId) && <MobileNav user={currentUser} view={activeView} unread={chatUnreadCount}
          pending={pendingApprovalCount} navigate={handleNavigate} openMenu={()=>setSidebarOpen(true)}/>}
      </div>
      <Suspense fallback={null}>
        <SystemSettings isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} settings={appSettings} onSave={handleSaveSettings} />
        <UserPreferencesModal isOpen={isUserPrefsOpen} onClose={() => setIsUserPrefsOpen(false)} preferences={userPrefs} onSave={handleSaveUserPrefs} theme={theme} onThemeChange={setTheme} />
      </Suspense>
    </div>
  );
}

export default App;
