import { useCallback, useEffect, useState } from 'react';
import Header from '../components/Layout/Header';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { apiClient } from '../api/client';
import type { Ticket } from '../types';
import SystemTicketSummary from '../components/Betslip/SystemTicketSummary';
import { Ticket as TicketIcon, RefreshCw, Clock3, CheckCircle2, XCircle, MinusCircle } from 'lucide-react';
import { formatTicketSelection, formatMarketSelectionLabel, translateTicketType } from '../utils/sportsbookLabels';
import { formatOdds } from '../utils/formatOdds';

const formatMoney=(value:number)=>Number.isFinite(value)?value.toLocaleString('sq-AL',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const TICKET_PAGE_SIZE=40;

type LiveMatchStats = {
  score?: {home:number|null;away:number|null};
  minute?: number|null;
  eventText?: string;
  homeStats?: Record<string,number|null>;
  awayStats?: Record<string,number|null>;
};
const statPair=(home:number|null|undefined,away:number|null|undefined)=>{
  if(home==null&&away==null)return null;
  return String(home??'–')+'-'+String(away??'–');
};

const ticketFetchError=(error:unknown)=>{
  const failure=error as {response?:{status?:number};message?:string};
  const status=Number(failure?.response?.status)||0;
  if(status===401)return 'Sesioni ka skaduar. Hyr përsëri për të parë biletat.';
  if(status===503)return 'Shërbimi i llogarisë është përkohësisht i padisponueshëm (HTTP 503).';
  if(status>=500)return `Serveri nuk arriti të ngarkojë biletat (HTTP ${status}).`;
  if(status>=400)return `Kërkesa për biletat u refuzua (HTTP ${status}).`;
  return 'Nuk u lidh dot me serverin gjatë ngarkimit të biletave.';
};

export default function MyBetsPage(){
  const {t}=useLanguage();
  const {isAuthenticated}=useAuth();
  const [activeTickets,setActiveTickets]=useState<Ticket[]>([]);
  const [historyTickets,setHistoryTickets]=useState<Ticket[]>([]);
  const [activeTab,setActiveTab]=useState<'active'|'history'>('active');
  const [loading,setLoading]=useState(true);
  const [refreshing,setRefreshing]=useState(false);
  const [activeLoaded,setActiveLoaded]=useState(false);
  const [historyLoaded,setHistoryLoaded]=useState(false);
  const [activeTotal,setActiveTotal]=useState(0),[historyTotal,setHistoryTotal]=useState(0);
  const [activeNextOffset,setActiveNextOffset]=useState(0),[historyNextOffset,setHistoryNextOffset]=useState(0);
  const [activeHasMore,setActiveHasMore]=useState(false),[historyHasMore,setHistoryHasMore]=useState(false);
  const [paging,setPaging]=useState(false);
  const [activeError,setActiveError]=useState<string|null>(null);
  const [historyError,setHistoryError]=useState<string|null>(null);
  const [liveStats,setLiveStats]=useState<Record<string,LiveMatchStats>>({});

  const fetchTickets=useCallback(async(silent=false)=>{
    if(silent)setRefreshing(true);else setLoading(true);
    const loadSection=async(
      endpoint:'/bets/active'|'/bets/history',
      setTickets:(tickets:Ticket[])=>void,
      setLoaded:(loaded:boolean)=>void,
      setTotal:(total:number)=>void,
      setNextOffset:(offset:number)=>void,
      setHasMore:(hasMore:boolean)=>void,
      setSectionError:(message:string|null)=>void,
    )=>{
      try{
        const response=await apiClient.get(endpoint,{params:{page:1,limit:TICKET_PAGE_SIZE,offset:0}});
        const page=response.data;
        const rows=Array.isArray(page)?page:Array.isArray(page?.items)?page.items:null;
        if(!rows)throw new Error('Invalid ticket response');
        setTickets(rows);
        setTotal(Number(page?.total??rows.length));
        setNextOffset(Number(page?.nextOffset??rows.length));
        setHasMore(page?.hasMore===true);
        setLoaded(true);
        setSectionError(null);
      }catch(error){
        console.error(`Failed to fetch ${endpoint}:`,error);
        setSectionError(`${endpoint==='/bets/active'?'Biletat aktive':'Historiku i biletave'}: ${ticketFetchError(error)}`);
      }
    };
    try{
      await Promise.all([
        loadSection('/bets/active',setActiveTickets,setActiveLoaded,setActiveTotal,setActiveNextOffset,setActiveHasMore,setActiveError),
        loadSection('/bets/history',setHistoryTickets,setHistoryLoaded,setHistoryTotal,setHistoryNextOffset,setHistoryHasMore,setHistoryError),
      ]);
    }finally{
      setLoading(false);
      setRefreshing(false);
    }
  },[]);

  const loadMore=useCallback(async()=>{
    if(paging)return;
    const active=activeTab==='active';
    const endpoint=active?'/bets/active':'/bets/history';
    const offset=active?activeNextOffset:historyNextOffset;
    const setTickets=active?setActiveTickets:setHistoryTickets;
    const setNextOffset=active?setActiveNextOffset:setHistoryNextOffset;
    const setHasMore=active?setActiveHasMore:setHistoryHasMore;
    const setSectionError=active?setActiveError:setHistoryError;
    setPaging(true);
    try{
      const response=await apiClient.get(endpoint,{params:{page:1,limit:TICKET_PAGE_SIZE,offset}});
      const page=response.data,rows=Array.isArray(page?.items)?page.items:(Array.isArray(page)?page:[]);
      setTickets(previous=>{
        const seen=new Set(previous.map(ticket=>ticket.id));
        return [...previous,...rows.filter((ticket:Ticket)=>!seen.has(ticket.id))];
      });
      setNextOffset(Number(page?.nextOffset??(offset+rows.length)));
      setHasMore(page?.hasMore===true);
      setSectionError(null);
    }catch(error){
      console.error(`Failed to load more ${endpoint}:`,error);
      setSectionError(ticketFetchError(error));
    }finally{setPaging(false);}
  },[activeTab,activeNextOffset,historyNextOffset,paging]);

  useEffect(()=>{
    if(!isAuthenticated){setLoading(false);return;}
    void fetchTickets();
  },[isAuthenticated,fetchTickets]);

  // Keep the live scoreboard on each active ticket independent of the slower
  // ticket-list refresh. The tracker endpoint reads the current Zizobet
  // counters: score, corners and yellow/red cards.
  useEffect(()=>{
    if(!isAuthenticated||!activeTickets.length)return;
    let cancelled=false;
    const matchIds=[...new Set(activeTickets.slice(0,TICKET_PAGE_SIZE).flatMap(ticket=>
      (ticket.lines??[]).map(line=>String(line.matchId)).filter(Boolean)))].slice(0,12);
    const refresh=async()=>{
      const values=await Promise.all(matchIds.map(async matchId=>{
        try{
          const response=await apiClient.get<LiveMatchStats>('/matches/'+encodeURIComponent(matchId)+'/tracker');
          return [matchId,response.data] as const;
        }catch{return null;}
      }));
      if(cancelled)return;
      const next=Object.fromEntries(values.filter((value):value is readonly [string,LiveMatchStats]=>value!==null));
      if(Object.keys(next).length)setLiveStats(previous=>({...previous,...next}));
    };
    void refresh();
    const timer=window.setInterval(()=>void refresh(),15000);
    return()=>{cancelled=true;window.clearInterval(timer);};
  },[isAuthenticated,activeTickets]);

  const formatDate=(dateStr?:string)=>{
    if(!dateStr)return '—';
    const date=new Date(dateStr);
    return Number.isFinite(date.getTime())?date.toLocaleString('sq-AL',{
      year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'
    }):'—';
  };
  const statusInfo=(status:string)=>{
    switch(status){
      case 'WON':return {label:t('tickets.won'),Icon:CheckCircle2,
        color:'text-emerald-300',border:'border-emerald-500/60',cardBorder:'border-emerald-500/50'};
      case 'LOST':return {label:t('tickets.lost'),Icon:XCircle,
        color:'text-rose-300',border:'border-rose-500/60',cardBorder:'border-rose-500/50'};
      case 'PENDING':return {label:t('tickets.pending'),Icon:Clock3,
        color:'text-slate-200',border:'border-slate-600'};
      case 'VOID':return {label:t('tickets.void'),Icon:MinusCircle,
        color:'text-slate-300',border:'border-slate-600'};
      default:return {label:status,Icon:MinusCircle,
        color:'text-slate-300',border:'border-slate-600'};
    }
  };

  const renderTicket=(ticket:Ticket)=>{
    const state=statusInfo(ticket.status),StatusIcon=state.Icon;
    return <article key={ticket.id}
      className={`overflow-hidden rounded-lg border ${state.cardBorder??'border-slate-700/80'} bg-[#151e2b] text-slate-100 shadow-sm`}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-700/70 bg-[#1b2736] px-4 py-3 sm:px-5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold tracking-wide text-slate-100">{translateTicketType(ticket.ticketType,t)}</span>
            <span className="rounded border border-slate-600/70 bg-[#101824] px-1.5 py-0.5 font-mono text-[11px] text-slate-300"
              title={ticket.id}>{ticket.bookingCode||ticket.id.slice(0,8).toUpperCase()}</span>
          </div>
          <p className="text-[11px] text-slate-400">{t('tickets.placed_at')}: {formatDate(ticket.placedAt)}</p>
        </div>
        <span className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border bg-[#121c29] px-2.5 py-1 text-xs font-semibold ${state.color} ${state.border}`}>
          <StatusIcon size={14} aria-hidden="true"/>{state.label}
        </span>
      </header>

      <div className="divide-y divide-slate-700/50 px-4 sm:px-5">
        {(ticket.lines??[]).map((line,index)=>{
          const lineState=statusInfo(line.status),LineIcon=lineState.Icon;
          return <div key={line.id||index} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold leading-snug text-slate-100">
                {line.matchName}
                {line.scoreAtPlacement && <span className="ml-1.5 font-bold text-slate-100">{line.scoreAtPlacementLabel ? `${line.scoreAtPlacementLabel} ` : ''}{line.scoreAtPlacement}</span>}
              </p>
              {liveStats[String(line.matchId)]&&(()=>{
                const live=liveStats[String(line.matchId)];
                const score=statPair(live.score?.home,live.score?.away);
                const corners=statPair(live.homeStats?.corners,live.awayStats?.corners);
                const yellow=statPair(live.homeStats?.yellow,live.awayStats?.yellow);
                const red=statPair(live.homeStats?.red,live.awayStats?.red);
                const parts=[
                  score?'Gola '+score:null,
                  corners?'Kornera '+corners:null,
                  yellow?'🟨 '+yellow:null,
                  red?'🟥 '+red:null,
                ].filter(Boolean);
                const clock=live.minute!=null?String(live.minute)+"′":live.eventText??"";
                return parts.length?<p className="mt-1 break-words text-[11px] font-medium text-emerald-300">LIVE{clock?" · "+clock:""} · {parts.join(' · ')}</p>:null;
              })()}
              <p className="mt-1 break-words text-xs leading-relaxed text-slate-400">
                {formatMarketSelectionLabel(line.marketName,line.marketLine,t)}
              </p>
              <p className="mt-0.5 break-words text-xs font-medium text-slate-200">
                {formatTicketSelection(line.outcomeName,line.marketName,line.matchName,t,line.outcomeCode)}
              </p>
            </div>
            <div className="flex flex-col items-end justify-between gap-1.5">
              <span className="font-mono text-sm font-semibold tabular-nums text-slate-100">@{formatOdds(line.settledOdds ?? line.oddsAtPlacement)}</span>
              <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${lineState.color}`}>
                <LineIcon size={12}/>{lineState.label}
              </span>
            </div>
          </div>;
        })}
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-slate-700 bg-[#111a27] px-4 py-3 sm:grid-cols-3 sm:px-5">
        <div>
          <div className="text-[11px] text-slate-400">{t('tickets.stake')}</div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">{formatMoney(ticket.stake)} <span className="text-xs font-normal text-slate-400">Lek</span></div>
        </div>
        {!ticket.system&&<div>
          <div className="text-[11px] text-slate-400">{t('tickets.total_odds')}</div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">@{formatOdds(ticket.totalOdds)}</div>
        </div>}
        <div className="col-span-2 sm:col-span-1">
          <div className="text-[11px] text-slate-400">{ticket.status==='PENDING'?t('Fitimi i mundshëm'):t('Fitimi i mundshëm')}</div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-100">
            {formatMoney(ticket.potentialPayout)} <span className="text-xs font-normal text-slate-400">Lek</span>
          </div>
        </div>
        {ticket.actualPayout!=null&&<div className="col-span-2 border-t border-slate-700/60 pt-2 sm:col-span-3">
          <span className="text-xs text-slate-400">{t('Fitimi real')}: </span>
          <span className="font-mono text-sm font-semibold tabular-nums text-slate-100">
            {formatMoney(ticket.actualPayout)} Lek
          </span>
        </div>}
        {ticket.potentialPayoutIsEstimated&&<p className="col-span-2 text-[11px] text-slate-400 sm:col-span-3">{t('Vlerë e rindërtuar nga shuma dhe koeficienti i ruajtur.')}</p>}
      </div>
      <SystemTicketSummary ticket={ticket}/>
      {ticket.settledAt&&ticket.status!=='PENDING'&&<footer className="border-t border-slate-700/60 px-4 py-2 text-[11px] text-slate-400 sm:px-5">
        {t('tickets.settled_at')}: {formatDate(ticket.settledAt)}
      </footer>}
    </article>;
  };

  const shown=activeTab==='active'?activeTickets:historyTickets;
  return <div className="flex min-h-[100dvh] flex-col bg-[#0d1420] text-slate-100">
    <Header/>
    <main className="mx-auto w-full max-w-6xl flex-1 px-3 py-5 sm:px-6 sm:py-7">
      {!isAuthenticated?<div className="rounded-lg border border-slate-700 bg-[#151e2b] p-7 text-center">
        <h1 className="text-lg font-semibold">{t('auth.login_title')}</h1>
        <p className="mt-2 text-sm text-slate-400">{t('tickets.no_tickets_logged_out')}</p>
      </div>:<>
        <header className="mb-5 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-[#192332]">
              <TicketIcon size={19} aria-hidden="true"/>
            </span>
            <div>
              <h1 className="text-lg font-semibold">{t('nav.myBets')}</h1>
              <p className="text-xs text-slate-400">{t('Biletat aktive dhe historiku yt')}</p>
            </div>
          </div>
          <button type="button" disabled={refreshing} onClick={()=>void fetchTickets(true)}
            aria-label="Rifresko biletat"
            className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md border border-slate-600 px-3 text-xs font-medium text-slate-200 hover:border-slate-400 disabled:opacity-50">
            <RefreshCw size={15} className={refreshing?'animate-spin':''}/>
            <span className="hidden sm:inline">Rifresko</span>
          </button>
        </header>
        <div role="tablist" aria-label="Gjendja e biletave"
          className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-slate-700 bg-[#151e2b] p-1">
          {([
            {key:'active',label:t('tickets.active_tickets'),count:activeLoaded?activeTotal:'—'},
            {key:'history',label:t('tickets.ticket_history'),count:historyLoaded?historyTotal:'—'},
          ] as const).map(tab=><button key={tab.key} type="button" role="tab"
            aria-selected={activeTab===tab.key} onClick={()=>setActiveTab(tab.key)}
            className={`min-h-10 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${activeTab===tab.key?'bg-slate-200 text-slate-950':'text-slate-300 hover:bg-slate-700/60'}`}>
            {tab.label} <span className="ml-1 font-mono tabular-nums opacity-75">({tab.count})</span>
          </button>)}
        </div>
        {(activeTab==='active'?activeError:historyError)&&<div role="alert" className="mb-4 rounded-md border border-amber-800/60 bg-amber-950/20 px-4 py-3 text-xs text-amber-200">
          {activeTab==='active'?activeError:historyError}
          {(activeTab==='active'?activeLoaded:historyLoaded)&&<p className="mt-1 text-amber-100/80">Të dhënat e fundit të ngarkuara ruhen dhe mbeten të shfaqura.</p>}
        </div>}
        {loading?<div role="status" className="py-14 text-center text-sm text-slate-400">{t('common.loading')}</div>:
          (!(activeTab==='active'?activeLoaded:historyLoaded)&&Boolean(activeTab==='active'?activeError:historyError))?
            <div className="rounded-lg border border-amber-800/50 bg-[#151e2b] px-5 py-10 text-center">
              <TicketIcon size={25} className="mx-auto text-amber-300"/>
              <p className="mt-3 text-sm text-slate-200">{activeTab==='active'?activeError:historyError}</p>
              <button type="button" onClick={()=>void fetchTickets(true)} className="mt-4 rounded-md border border-slate-600 px-4 py-2 text-xs font-semibold text-slate-100 hover:border-slate-400">Provo përsëri</button>
            </div>:
          shown.length===0?<div className="rounded-lg border border-slate-700 bg-[#151e2b] px-5 py-12 text-center">
            <TicketIcon size={25} className="mx-auto text-slate-500"/>
            <p className="mt-3 text-sm text-slate-300">
              {activeTab==='active'?t('tickets.no_active_tickets'):t('tickets.no_history_tickets')}
            </p>
          </div>:<section className="space-y-3" aria-label={activeTab==='active'?'Biletat aktive':'Historiku i biletave'}>
            {shown.map(renderTicket)}
          </section>}
        {(activeTab==='active'?activeHasMore:historyHasMore)&&<div className="mt-4 flex justify-center">
          <button type="button" onClick={()=>void loadMore()} disabled={paging}
            className="rounded-md border border-slate-600 px-5 py-2.5 text-xs font-semibold text-slate-100 hover:border-slate-400 disabled:opacity-50">
            {paging?'Duke ngarkuar…':'Ngarko më shumë bileta'}
          </button>
        </div>}
      </>}
    </main>
  </div>;
}
