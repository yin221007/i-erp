import React, {useState} from 'react';
import {API_URL} from '../lib/api';

// 手机容器可能将 API 指向独立域名。头像和上传文件必须使用同一服务。
function resolveAvatar(url?:string) {
  if (!url) return '';
  return url.startsWith('/api/uploads/') ? API_URL.replace(/\/$/,'')+url.slice(4) : url;
}

export default function Avatar({url,name,backup}:{url?:string;name?:string;backup?:string}) {
  const [failed,setFailed] = useState<string[]>([]);
  const src = [resolveAvatar(url),resolveAvatar(backup)].find(value=>value && !failed.includes(value));
  return src ?
    <img key={src} src={src} alt={name || '头像'} onError={()=>setFailed(list=>[...list,src])}
      decoding="async" referrerPolicy="no-referrer" className="block w-full h-full object-cover"/> :
    <span role="img" aria-label={name || '头像'} className="flex h-full w-full items-center justify-center bg-sky-100 text-sm font-semibold text-sky-900 dark:bg-slate-700 dark:text-sky-100">
      {Array.from(name?.trim() || '员')[0]}
    </span>;
}
