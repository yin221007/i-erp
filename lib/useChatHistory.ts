import {useEffect,useRef,useState} from 'react';
import type {ChatMessage} from '../types';
import {API_URL,ApiError,apiJson} from './api';

type Summary = {id:string;total:number;latest:string;unread:number;modified:number};
export type ChatSummary = {channels:Summary[];days:Record<string,number>};
type Page = {items:ChatMessage[];more:boolean};
type Cache = Page & {key:string;total:number;modified:number};
const blank:Cache={items:[],more:false,key:'',total:0,modified:0};
const cursor=(m:ChatMessage)=>JSON.stringify([m.timestamp,m.id]);

export function useChatHistory(channelId:string, summary:ChatSummary|null, query:string) {
  const [cache,setCache]=useState<Cache>(blank);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,retryFetch]=useState(0);
  const request=useRef<AbortController|null>(null);
  const key=JSON.stringify([channelId,query]);
  const remote=summary!==null;
  const stats=summary?.channels.find(c=>c.id===channelId);
  const total=stats?.total||0, modified=stats?.modified||0, latest=stats?.latest||'';
  const current=cache.key===key ? cache : blank;

  const fetchPage=async (older:boolean)=>{
    if(!remote || !channelId) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current=controller;
    setBusy(true); setError('');
    const params=new URLSearchParams({sync:'page',channelId,q:query});
    const last=current.items.at(-1);
    const delta=!older && !query && last && total>current.total && total-current.total<=50;
    if(older && current.items.length) params.set('before',cursor(current.items[0]));
    if(delta && last) params.set('after',cursor(last));
    const read=()=>apiJson<Page>(API_URL+'/messages?'+params,{signal:controller.signal});
    const timer=window.setTimeout(()=>controller.abort(),15000);
    try {
      let page=await read();
      // 增量数量不一致可能有删除、补录或跨页并发，重新取最新一页。
      if(delta && (page.more || page.items.length!==total-current.total)){
        params.delete('after');
        page=await read();
      }
      if(request.current!==controller) return;
      const fresh=page.items.filter(m=>m.channelId===channelId);
      const items=older ? [...fresh,...current.items] : params.has('after') ? [...current.items,...fresh] : fresh;
      setCache({key,total,modified,items:[...new Map(items.map(m=>[m.id,m])).values()],
        more:params.has('after')?current.more:page.more});
    } catch (error) {
      if(request.current===controller) {
        if(error instanceof ApiError && error.status===403) setCache(blank);
        setError('消息读取失败，点击重试');
      }
    } finally {
      clearTimeout(timer);
      if(request.current===controller) setBusy(false);
    }
  };
  useEffect(()=>{
    // 切换会话或搜索时废弃旧请求，即使响应乱序也不会写进新会话。
    if(!remote || !channelId){setCache(blank);setBusy(false);setError('');return;}
    const timer=window.setTimeout(()=>void fetchPage(false),query?280:0);
    return ()=>{clearTimeout(timer);request.current?.abort();request.current=null;};
  },[key,remote,total,modified,latest,retry]);

  return {items:current.items,more:current.more,busy,error,retry:()=>retryFetch(n=>n+1),
    older:()=>fetchPage(true),
    // 只把服务端已确认的消息放入原会话。下一次摘要刷新仍按服务端游标核对。
    sent:(message:ChatMessage)=>{
      if(query || message.channelId!==channelId) return;
      setCache(prev=>prev.key===key && !prev.items.some(m=>m.id===message.id)
        ? {...prev,items:[...prev.items,message],total:prev.total+1} : prev);
    },
    remove:(id:string)=>setCache(prev=>({...prev,items:prev.items.filter(m=>m.id!==id)}))};
}

export function useChatSearch(term:string,remote:boolean){
  const [matches,setMatches]=useState<string[]>([]);
  useEffect(()=>{
    setMatches([]);
    if(!remote || !term.trim())return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void apiJson<string[]>(API_URL+'/messages?sync=search&q='+encodeURIComponent(term.trim().slice(0,120)),
        {signal:controller.signal}).then(ids=>{if(!controller.signal.aborted)setMatches(ids);}).catch(()=>{});
    },280);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[term,remote]);
  return matches;
}
