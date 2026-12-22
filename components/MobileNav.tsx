import React from 'react';
import { CalendarDays, MessageSquare, Briefcase, ClipboardCheck, LayoutGrid } from 'lucide-react';
import type { User } from '../types';
import { ALLOWED_DEPARTMENTS_FOR_CORE } from '../constants';

type Props = {
  user:User; view:string; unread:number; pending:number; openMenu:()=>void;
  navigate:(view:string)=>void;
};

export default function MobileNav({user,view,unread,pending,openMenu,navigate}:Props) {
  const projects = user.isDefaultAdmin || user.role==='Admin' || ALLOWED_DEPARTMENTS_FOR_CORE.includes(user.department);
  const entries = [
    {id:'home', title:'今日', icon:CalendarDays},
    {id:'chat', title:'消息', icon:MessageSquare, count:unread},
    ...(projects ? [{id:'projects', title:'工程', icon:Briefcase}] : []),
    {id:'approvals', title:'审批', icon:ClipboardCheck, count:pending},
    {id:'more', title:'更多', icon:LayoutGrid}
  ];
  const selected = entries.some(e=>e.id===view) ? view : 'more';
  return <nav aria-label="常用功能" className="mobile-nav md:hidden flex shrink-0 gap-1 border-t border-slate-200 bg-white p-1 dark:bg-slate-900 dark:border-slate-700">
    {entries.map(({id,title,icon:Icon,count})=><button key={id} aria-current={selected===id?'page':undefined}
      className="relative flex-1 flex flex-col items-center justify-center gap-1 rounded-xl text-xs font-semibold min-h-14 text-slate-600 dark:text-slate-300"
      onClick={()=>id==='more'?openMenu():navigate(id)}>
      <Icon size={21} aria-hidden="true"/>{title}
      {!!count && <span className="absolute top-0 left-[60%] px-1.5 rounded-full bg-red-600 text-white text-xs">{count>99?'99+':count}</span>}
    </button>)}
  </nav>;
}
