import {createDotsPanel} from './dots.js';
import {createAgentPanel} from './agent-panel.js';
import {renderAsyncQuestions, syncAsyncQuestions} from './async-questions.js';
import {createChromiumPanel} from './chromium-panel.js';
import {createPreviewPanel} from './preview-panel.js';
import {createGitPanel} from './git-panel.js';
import {isWorkspaceMetadata, workspaceTransferBytes, workspaceTransferEntries} from './workspace-entries.js';
import {createDraftSync} from './draft-sync.js';
import {desktopUI} from "./desktop.js";
import {controls} from "./controls.js";
import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState } from './ui-core.js';
import {artifacts} from './artifacts.js';
import { agentMessageText, previewKind, localImageUrl, localDownloadUrl, renderAssistantMarkdown, renderFileMarkdown, renderItemImages } from './rendering.js';
import { codexIcon, hydrateCodexIcons } from './codex-icons.js';
import { createDomI18n, createI18n } from './i18n.js';
import { buildApprovalModel, isApprovalRequest, createReviewPreferences, parseUnifiedDiff, permissionRows, splitDiffHunk, summarizeActivity, unifiedDiffFromFileChanges } from './codex-surfaces.js';
import { browserSandboxFor, normalizeBrowserUrl } from './browser-panel.js';
import { NO_ACTIVE_TURN, THREAD_NOT_FOUND, bridgeErrorCode, createBridgeError, threadInputErrorMessage } from './bridge-errors.js';
import { beginPending, endPending, reducedMotion, revealScene } from './ui-motion.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
globalThis.__renderAssistantMarkdown = renderAssistantMarkdown;
const $ = (s) => document.querySelector(s);
const i18n=globalThis.__codexWebuiI18n||createI18n();
globalThis.__codexWebuiI18n=i18n;
globalThis.__codexWebuiDomI18n=globalThis.__codexWebuiDomI18n||createDomI18n(i18n);
const t=(message,values)=>i18n.t(message,values);
const state = { ws:null, events:null, transport:'connecting', wsFallbackTimer:null, rpcId:1, pending:new Map(), threads:[], active:null, models:[], selectedModel:'', workspaceContext:null, projectless:false, composerMode:'local', planMode:false, permissionMode:localStorage.getItem('codex-webui-permission-mode')||'default', permissionProfiles:[], permissionVisibility:{autoReview:true,fullAccess:localStorage.getItem('codex-webui-permission-full-access')!=='false'}, goalMode:false, backgroundAgentsVisible:false, cloudStartingState:null, placeholderText:null, composerMentions:[], composerImages:[], turnWindow:null, tokenUsage:new Map(), items:new Map(), turns:new Map(), activities:new Map(), activityItems:new Map(), sideTasks:new Map(), dividers:new Map(), changes:new Map(), requestCards:new Map(), turnDiffs:new Map(), activeReview:null, account:null, connected:false, config:{home:'',defaultCwd:'',projectless:false} };
const desk=desktopUI({state,rpc,renderThreads,renderSideTasks,updateEfforts,syncModelLabel,toast,i18n});
let folderBrowse={path:'~',parent:null,selected:null};
const reviewPreferences=createReviewPreferences(JSON.parse(localStorage.getItem('codex-webui-review-preferences')||'{}'));
let reviewPatchState='undo';
let sidePanelReturnFocus=null,summaryPanelReturnFocus=null,imageViewerReturnFocus=null;
let bottomPanelLastView=null;
let pendingFullAccessAction='select';
let settingsMobileLayout=matchMedia('(max-width:480px)').matches;
const createTerminalState=(hostId,panelId)=>({hostId,panelId,term:null,fit:null,ws:null,resizeObserver:null,reconnectTimer:null});
const terminalStates={bottom:createTerminalState('terminalHost','bottomPanel'),side:createTerminalState('sideTerminalHost','sidePanel')};
const browserState={history:[],index:-1,loadTimer:null,loadRequest:0};
const accountRequestGate=createLatestRequestGate();
const accountUsageRequestGate=createLatestRequestGate();
let accountUsage=null;
let accountUsageRefreshTimer;
const workspaceContextRequestGate=createLatestRequestGate();
const permissionProfileRequestGate=createLatestRequestGate();
const threadNavigationRequestGate=createLatestRequestGate();
const autocompleteState={match:null,items:[],selected:0,requestId:0,message:''};
const ACTIVE_THREAD_STORAGE_KEY='codex-webui-active-thread';
const SIDEBAR_PROJECT_EXPANSION_KEY='codex-webui-sidebar-project-expansion';
const sidebarActiveTurns=new Map();
const pendingApprovals=new Map();
const sidebarProjectExpansion=(()=>{try{return JSON.parse(localStorage.getItem(SIDEBAR_PROJECT_EXPANSION_KEY)||'{}')}catch{return{}}})();
const ACTIVE_THREAD_SYNC_ACTIVE_MS=800,ACTIVE_THREAD_SYNC_IDLE_MS=2400,THREAD_LIST_POLL_MS=3000;
let activeThreadSyncTimer=null,activeThreadSyncGeneration=0,activeThreadSyncPromise=null,activeThreadSyncPromiseGeneration=-1,activeThreadSyncSignature='',threadListTimer=null,threadListInFlight=false,threadListSignature='';

const icons = {
  chevron:codexIcon('chevronRight','activity-chevron'),
  terminal:codexIcon('terminal'),
  file:codexIcon('file'),
  search:codexIcon('search'),
  tool:codexIcon('wrench'),
  check:codexIcon('check'),
};
hydrateCodexIcons();

const WS_CONNECT_TIMEOUT_MS=5000;
function transportSwitchError(){const error=new Error('Bridge transport changed');error.silentTransportSwitch=true;return error}
function clearWsFallbackTimer(){clearTimeout(state.wsFallbackTimer);state.wsFallbackTimer=null}
function rejectWebSocketPending(){for(const pending of state.pending.values())pending.reject(transportSwitchError());state.pending.clear()}
async function postBridge(path,payload){const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),cache:'no-store'}),data=await response.json().catch(()=>({}));if(!response.ok)throw createBridgeError(data.error||'Codex bridge request failed',data.code);return data}
function connectSse(){
  if(state.events)return;
  state.transport='sse';state.connected=false;setStatus('connecting','Connecting to Codex');syncTurnWorkingIndicator();
  const events=new EventSource('/api/events');state.events=events;
  events.onmessage=event=>{try{handle(JSON.parse(event.data))}catch{}};
  events.onerror=()=>{if(state.events===events){state.connected=false;syncPendingApprovals([]);setStatus('connecting','Connecting to Codex')}};
}
function fallbackToSse(ws){
  if(state.transport==='sse'||(ws&&state.ws!==ws))return;
  clearWsFallbackTimer();rejectWebSocketPending();state.connected=false;syncPendingApprovals([]);
  if(ws){ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;try{ws.close()}catch{}}
  state.ws=null;connectSse();
}
function connect(bridge){
  if(state.transport==='sse'||state.ws)return;
  const proto=location.protocol==='https:'?'wss:':'ws:';
  let ws;
  try{ws=bridge?.socket??new WebSocket(`${proto}//${location.host}/ws`)}catch{fallbackToSse();return}
  state.transport='ws';state.ws=ws;
  const fallback=()=>fallbackToSse(ws);
  state.wsFallbackTimer=setTimeout(fallback,WS_CONNECT_TIMEOUT_MS);
  ws.onopen=()=>{if(state.ws===ws)setStatus('connecting','Connecting to Codex')};
  ws.onmessage=(event)=>{if(state.ws!==ws)return;try{const message=JSON.parse(event.data);clearWsFallbackTimer();handle(message)}catch{fallback()}};
  ws.onerror=fallback;ws.onclose=fallback;
  if(ws.readyState>=WebSocket.CLOSING){fallback();return}
  for(const event of bridge?.pending??[])ws.onmessage?.(event);
}
function rpc(method,params={}){
  const id=state.rpcId++;
  if(state.transport==='sse')return postBridge('/api/rpc',{id,method,params}).then(message=>{if(message.type!=='rpc/result')throw createBridgeError(message.error||'Codex bridge request failed',message.code);return message.result});
  if(state.ws?.readyState===WebSocket.OPEN){try{state.ws.send(JSON.stringify({type:'rpc',id,method,params}));return new Promise((resolve,reject)=>state.pending.set(id,{resolve,reject}))}catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}}
  return Promise.reject(transportSwitchError());
}
function respondToCodex(request,result){
  const payload={type:'codex/response',requestId:request.id,result,approvalToken:request.approvalToken};
  if(state.transport==='sse')return postBridge('/api/codex/respond',payload).then(message=>{
    if(message.type==='rpc/error')throw createBridgeError(message.error,message.code);
    return message;
  });
  if(state.ws?.readyState!==WebSocket.OPEN)return Promise.reject(transportSwitchError());
  try{
    if(!request.approvalToken){
      state.ws.send(JSON.stringify(payload));
      return Promise.resolve();
    }
    const id=state.rpcId++;
    state.ws.send(JSON.stringify({...payload,id}));
    return new Promise((resolve,reject)=>state.pending.set(id,{resolve,reject}));
  }catch{
    fallbackToSse(state.ws);
    return Promise.reject(transportSwitchError());
  }
}
function handle(message){
  if(message.type==='bridge/status'){
    if(message.status==='connected')$('#settingsCodexVersion').textContent=message.codexVersion||'—';
    if(message.status==='connected'){const shouldLoad=!state.connected;state.connected=true;setStatus('connected','Codex connected');if(shouldLoad){syncTurnWorkingIndicator();loadInitial().then(()=>{
      const page=$('#settingsPlaceholderRows').dataset.waitingForBridge;
      if(page&&$('#settingsDialog').open&&$('#settingsContent').dataset.page===page)renderSettingsPlaceholder(page);
    });requestTaskNotifyPermission();if($('#settingsDialog').open&&$('#settingsContent').dataset.page==='tools')renderSettingsTools()}}
    else{state.connected=false;syncPendingApprovals([]);if(message.status==='disconnected')setStatus('error','Codex disconnected');else setStatus('connecting','Connecting to Codex');syncTurnWorkingIndicator()}
    return;
  }
  if(message.type==='rpc/result'||message.type==='rpc/error'){
    const p=state.pending.get(message.id);if(!p)return;state.pending.delete(message.id);
    message.type==='rpc/result'?p.resolve(message.result):p.reject(createBridgeError(message.error,message.code));return;
  }
  if(message.type==='codex/notification') onNotification(message.payload.method,message.payload.params||{});
  if(message.type==='codex/request') onServerRequest(message.payload);
  if(message.type==='codex/approvals') syncPendingApprovals(message.requests);
}
let settingsConnectionMessage='Connecting to Codex';
function setStatus(kind,text){
  settingsConnectionMessage=text||kind;
  $('#settingsConnection').textContent=t(settingsConnectionMessage);
  const hint=$('#bridgeStatus');
  if(kind==='connecting'){
    if(hint.getAttribute('aria-busy')!=='true')beginPending(hint);
  }else endPending(hint);
  hint.textContent=kind==='connected'?'':t(text||kind);
  $('#statusDot').className='status-dot'+(kind==='connected'?' connected':kind==='error'?' error':'');
  $('#statusText').textContent=t(text||kind);
}
async function loadInitial(refreshAccount=false){
  loadAccount(refreshAccount);
  const remembered=localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
  const restore=!state.active&&remembered?openThread(remembered):null;
  const list=$('#threadList'),modelButton=$('#modelButton');
  const finishList=beginPending(list),finishModels=beginPending(modelButton);
  if(!state.models.length)$('#modelLabel').textContent=t('Loading models…');
  try{
    await Promise.all([
      restore,
      rpc('thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc'}).then(result=>{
        applyThreadSummaries(result.data||[]);void desk.loadPins();
        scheduleThreadListRefresh();
      }).catch(error=>{
        const placeholder=list.querySelector('.startup-pending');
        if(placeholder&&!error?.silentTransportSwitch){placeholder.classList.remove('startup-pending');placeholder.textContent=t('Could not load chats')}
        throw error;
      }).finally(finishList),
      rpc('model/list',{limit:200}).then(result=>{
        state.models=filterAppModels(result.data||[]);
        renderModels();desk.restore();
      }).finally(()=>{finishModels();if(!state.models.length)syncModelLabel()}),
      loadPermissionProfiles(),
      desk.syncPreferences().catch(()=>toast('Could not sync chat preferences'))
    ]);
  }catch(e){if(!e?.silentTransportSwitch)toast(e.message);}
}
async function loadAccount(refresh=false){
  const requestId=accountRequestGate.next();
  accountUsageRequestGate.next();
  clearTimeout(accountUsageRefreshTimer);
  accountUsage=null; usageError=false;
  loadAccountUsage();
  try{const response=await fetch(`/api/account${refresh?'?refresh=1':''}`,{cache:'no-store'}),account=await response.json();if(!response.ok)throw new Error(account.error||'Cannot load account');if(!accountRequestGate.isCurrent(requestId))return;renderAccount(account)}catch{if(accountRequestGate.isCurrent(requestId))renderAccount({displayName:null,avatarUrl:null,planType:null,initials:'?'})}
}
let usageBusy=false, usageError=false;
async function loadAccountUsage(){
  if(!state.connected||usageBusy)return;
  usageBusy=true;
  const requestId=accountUsageRequestGate.next();
  renderAccountUsage();
  try{
    const usage=await rpc('account/rateLimits/read');
    if(!accountUsageRequestGate.isCurrent(requestId))return;
    accountUsage=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
    usageError=false;
  }catch{usageError=true}
  finally{usageBusy=false;renderAccountUsage();if(!accountUsageRequestGate.isCurrent(requestId))scheduleAccountUsageRefresh()}
}
function scheduleAccountUsageRefresh(){
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer=setTimeout(loadAccountUsage,500);
}
function renderAccountUsage(){
  const windows=[accountUsage?.primary,accountUsage?.secondary].filter(w=>Number.isFinite(w?.usedPercent));
  for(const block of document.querySelectorAll('.lx-quota')){
    const button=block.querySelector('button');
    if(button){button.disabled=usageBusy;button.onclick=loadAccountUsage}
    const message=block.querySelector('small');
    message.textContent=usageError?(windows.length?'Usage data is out of date':'Could not load usage limits'):windows.length?'':usageBusy?'Loading…':'No usage data yet';
    message.hidden=!message.textContent;
    const rows=block.querySelector('.lx-limits');
    rows.replaceChildren();
    for(const w of windows){
      const mins=w.windowDurationMins;
      const label=mins===300?t('5 hours'):mins===10080?t('Weekly'):mins?t('{minutes} min',{minutes:mins}):t('Usage');
      const remaining=Math.max(0,Math.min(100,100-w.usedPercent));
      const row=document.createElement('div');
      row.className='lx-limit';
      row.innerHTML='<span></span><time></time><b></b><progress max="100"></progress>';
      row.firstElementChild.textContent=label;
      row.querySelector('b').textContent=remaining+'%';
      const bar=row.querySelector('progress');
      bar.value=remaining;bar.setAttribute('aria-label',label);
      if(remaining<=15)bar.classList.add('low');
      if(w.resetsAt){
        const date=new Date(w.resetsAt*1000);
        const time=row.querySelector('time');
        if(Number.isFinite(date.getTime())){
          const opts={hour:'2-digit',minute:'2-digit'};
          if(date.toDateString()!==new Date().toDateString())Object.assign(opts,{month:'short',day:'numeric'});
          time.textContent='↻ '+date.toLocaleString(document.documentElement.lang,opts);
          time.title=t('Limit resets · {time}',{time:date.toLocaleString(i18n.locale)});
        }
      }
      rows.append(row);
    }
  }
}
setInterval(()=>{if(!document.hidden)loadAccountUsage()},60000);
function hasAccountMenu(account){return account?.type!=='apiKey'&&account?.type!=='amazonBedrock'}
function renderAccount(account){
  state.account=account;
  const displayName=account?.displayName?.trim()||t('Settings'),initials=account?.initials?.trim()||'?',type=account?.type||'unknown',plan=account?.planType?`${account.planType.charAt(0).toUpperCase()}${account.planType.slice(1)} plan`:type==='apiKey'?t('API key mode'):type==='amazonBedrock'?'Amazon Bedrock':'';
  const hasProfile=type==='chatgpt';
  $('#accountName').textContent=displayName;$('#accountMenuName').textContent=displayName;$('#settingsAccountName').textContent=displayName;$('#accountFooterMeta').textContent='';$('#accountMenuSubtitle').textContent=plan;$('#settingsAccountMeta').textContent=plan||t('Codex account');
  $('#accountButton').setAttribute('aria-label',t(hasAccountMenu(account)?'Open profile menu':'Open settings'));
  const avatarUrl=hasProfile&&typeof account?.avatarUrl==='string'&&account.avatarUrl.startsWith('/api/account/avatar')?account.avatarUrl:'',profileAvatars=[$('#accountMenuAvatar'),$('#settingsAccountAvatar')],footerAvatar=$('#accountAvatar'),profileAvatarClass=avatar=>`account-avatar${avatar.id==='accountMenuAvatar'?' account-menu-avatar':''}`;for(const avatar of profileAvatars){avatar.dataset.imageUrl=avatarUrl;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}
  if(hasProfile){footerAvatar.dataset.imageUrl=avatarUrl;footerAvatar.className='account-avatar account-initials';footerAvatar.textContent=initials;profileAvatars.unshift(footerAvatar)}else{footerAvatar.dataset.imageUrl='';footerAvatar.className='account-avatar account-settings-icon';footerAvatar.innerHTML=codexIcon('wrench')}
  if(avatarUrl){const image=new Image;image.alt='';image.src=`${avatarUrl}?v=${Date.now()}`;image.onload=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=profileAvatarClass(avatar);avatar.replaceChildren(image.cloneNode())}};image.onerror=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}}}
  if(!hasAccountMenu(account))toggleAccountMenu(false);
  $('.account-menu-identity').hidden=!hasProfile;
  $('#accountProfile').hidden=!hasProfile;$('#accountUsage').hidden=!hasProfile;$('#accountLogout').hidden=!hasProfile;
  const accountSettingsPage=$('[data-settings-page="profile"]');if(accountSettingsPage){accountSettingsPage.dataset.settingsAvailable=String(hasProfile);if(!hasProfile&&accountSettingsPage.classList.contains('active'))setSettingsPage('general-settings');filterSettingsNavigation($('#settingsSearch')?.value||'')}
  syncPermissionSettings();syncPermissionControl();
}
function toggleAccountMenu(force){const menu=$('#accountMenu'),open=force??menu.hidden;menu.hidden=!open;$('#accountButton').setAttribute('aria-expanded',String(open))}
const settingsPageAliases={general:'general-settings',account:'profile',keyboard:'keyboard-shortcuts',connections:'tools','skills-settings':'tools',language:'appearance'};
const settingsPages={
  'general-settings':{title:'General'},appearance:{title:'Appearance'},tools:{title:'Tools'},agent:{title:'Configuration'},profile:{title:'Profile'},'keyboard-shortcuts':{title:'Keyboard shortcuts'},
  'plugins-settings':{title:'Plugins',rows:[['Installed plugins','None'],['Plugin sources','Not configured']]},'browser-use':{title:'Browser',rows:[['Browser access','Not configured'],['Network access','Inherited from permissions']]},'computer-use':{title:'Computer use',rows:[['Computer use','Not configured']]},
  schedule:{title:'Schedule'},'cloud-settings':{title:'Cloud preferences',rows:[['Diff view','Unified'],['Branch format','Default']]},'cloud-environments':{title:'Cloud environments',rows:[['Environments','None']]},'code-review':{title:'Code review',rows:[['Review instructions','Not configured']]},'git-settings':{title:'Git',rows:[['Git integration','System default']]},'hooks-settings':{title:'Hooks',rows:[['Configured hooks','None']]},worktrees:{title:'Worktrees',rows:[['Worktree behavior','Default']]},'data-controls':{title:'Archived chats',rows:[['Archived chats','None']]},
};
function normalizeSettingsPage(page='general-settings'){if(!document.querySelector('[data-settings-page="'+CSS.escape(settingsPageAliases[page]||page)+'"]'))return 'general-settings';const candidate=settingsPageAliases[page]||page;return settingsPages[candidate]?candidate:'general-settings'}
function settingsRoutePage(pathname=location.pathname){const match=pathname.match(/^\/settings(?:\/([^/]+))?\/?$/);return match?normalizeSettingsPage(match[1]||'general-settings'):null}
function settingsPlaceholderRows(page){if(page==='agent')return[['Model',modelDisplay(selectedModel())],['Reasoning effort',reasoningLabel($('#effortSelect').value)],['Approval',selectedPermission().label],];return settingsPages[page]?.rows||[]}
function renderSettingsPlaceholder(page){const definition=settingsPages[page],title=$('#settingsPlaceholderTitle'),description=$('#settingsPlaceholderDescription'),rows=$('#settingsPlaceholderRows');title.textContent=t(definition.title);description.hidden=true;description.textContent='';rows.replaceChildren();
  delete rows.dataset.waitingForBridge;
  if(['schedule','data-controls'].includes(page)){
    if(state.connected)return extra.panel(page,rows);
    rows.dataset.waitingForBridge=page;
    rows.textContent=t('Connecting to Codex');
    return;
  }
  for(const [label,value] of settingsPlaceholderRows(page)){const row=document.createElement('div');row.className='settings-row settings-readonly-row';const copy=document.createElement('span'),strong=document.createElement('strong'),status=document.createElement('span');strong.textContent=t(label);copy.append(strong);status.textContent=t(value);row.append(copy,status);rows.append(row)}}
function renderSettingsTools(){
  const mcp=$('#settingsMcp'),skills=$('#settingsSkills');
  if(!state.connected){
    mcp.textContent=t('Connecting to Codex');
    skills.replaceChildren();
    return;
  }
  void extra.panel('connections',mcp);
  void extra.panel('skills-settings',skills);
}
function setSettingsPage(page='general-settings',{updateRoute=true}={}){const previous=$('#settingsContent').dataset.page;const selected=normalizeSettingsPage(page),contentPage=['general-settings','appearance','tools','profile','keyboard-shortcuts'].includes(selected)?selected:'placeholder';for(const button of document.querySelectorAll('[data-settings-page]'))button.classList.toggle('active',button.dataset.settingsPage===selected);for(const content of document.querySelectorAll('[data-settings-content]'))content.hidden=content.dataset.settingsContent!==contentPage;if(contentPage==='placeholder')renderSettingsPlaceholder(selected);if(selected==='tools')renderSettingsTools();$('#settingsPageTitle').textContent=t(settingsPages[selected].title);$('#settingsContent').dataset.page=selected;if(previous!==selected)revealScene(document.querySelector(`[data-settings-content="${contentPage}"]`),'forward');$('#settingsContent')?.scrollTo({top:0});if(updateRoute&&settingsRoutePage())history.replaceState({...history.state,codexWebuiSettings:true},'',`/settings/${selected}`)}
function filterSettingsNavigation(query=''){const normalized=query.trim().toLocaleLowerCase(),clear=$('#clearSettingsSearch');let visible=0;if(clear)clear.hidden=!normalized;for(const group of document.querySelectorAll('[data-settings-group]')){let groupVisible=0;for(const button of group.querySelectorAll('[data-settings-page]')){const available=button.dataset.settingsAvailable!=='false',matches=!normalized||[button.textContent,...(button.dataset.settingsPage==='tools'?['MCP',t('Skills')]:button.dataset.settingsPage==='appearance'?[t('Language')]:[])].some(label=>label.toLocaleLowerCase().includes(normalized));button.hidden=!available||!matches;if(!button.hidden){groupVisible++;visible++}}group.hidden=groupVisible===0}$('#settingsNavEmpty').hidden=visible!==0}
function clearSettingsSearch(){const input=$('#settingsSearch');input.value='';filterSettingsNavigation();input.focus()}
function showSettingsMobileNavigation(){const dialog=$('#settingsDialog');dialog.dataset.mobilePage='false';revealScene(dialog.querySelector('.settings-nav'),'back');requestAnimationFrame(()=>$('#closeSettingsNav').focus({preventScroll:true}))}
function syncSettingsResponsiveLayout(){const mobile=matchMedia('(max-width:480px)').matches;if(mobile===settingsMobileLayout)return;settingsMobileLayout=mobile;const dialog=$('#settingsDialog');if(dialog.open)dialog.dataset.mobilePage=String(mobile)}
function hideSettings(){const dialog=$('#settingsDialog');if(dialog.open)dialog.close();document.body.classList.remove('settings-open');$('#settingsTopTitle').hidden=true}
function closeSettings(){if(settingsRoutePage()){if(typeof history.state?.codexSettingsReturnPath==='string'){history.back();return}history.replaceState({},'','/');hideSettings();return}hideSettings()}
$('#closeSettingsNav').onclick=closeSettings;$('#settingsMobileBack').onclick=showSettingsMobileNavigation;for(const button of document.querySelectorAll('.settings-page .settings-mobile-back'))button.onclick=showSettingsMobileNavigation;$('#settingsSearch').oninput=event=>filterSettingsNavigation(event.currentTarget.value);$('#clearSettingsSearch').onclick=clearSettingsSearch;$('#settingsSearch').onkeydown=event=>{if(event.key==='Escape'&&event.currentTarget.value){event.preventDefault();clearSettingsSearch()}};addEventListener('resize',syncSettingsResponsiveLayout);addEventListener('popstate',()=>{const page=settingsRoutePage();if(page){showSettings(page,{updateRoute:false});return}hideSettings()});
function showSettings(page='general-settings',{updateRoute=true}={}){toggleAccountMenu(false);syncPermissionSettings();$('#settingsPermissionValue').textContent=t(selectedPermission().label);$('#settingsProjectValue').textContent=state.projectless?t('No project'):shortPath(state.active?.cwd||$('#projectPath').textContent);$('#settingsSearch').value='';filterSettingsNavigation();setSettingsPage(page,{updateRoute});const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;settingsMobileLayout=mobile;dialog.dataset.mobilePage=String(mobile);if(!dialog.open)dialog.show();document.body.classList.add('settings-open');$('#settingsTopTitle').hidden=false;requestAnimationFrame(()=>{const target=mobile?dialog.querySelector('[data-settings-content]:not([hidden]) .settings-mobile-back'):document.querySelector('.settings-nav-back');target?.focus()})}
function openSettings(page='general-settings'){const selected=normalizeSettingsPage(page),current=settingsRoutePage();if(!current){history.pushState({codexWebuiSettings:true,codexSettingsReturnPath:location.pathname+location.search+location.hash},'',`/settings/${selected}`)}else if(current!==selected){history.replaceState({...history.state,codexWebuiSettings:true},'',`/settings/${selected}`)}showSettings(selected,{updateRoute:false})}
const reasoningLabels={none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'Extra High',max:'Max',ultra:'Ultra',persistent:'Persistent'};
function reasoningLabel(value){return t(reasoningLabels[value]||String(value||'Medium'))}
function modelDisplay(model,stripPrefix=false){const value=String(model?.displayName||model?.model||state.selectedModel||'Select model').trim();if(!stripPrefix)return value;return value.replace(/^GPT-/i,'').trim()||value}
function selectedModel(){return state.models.find(x=>x.model===state.selectedModel)}
function renderModels(){
  const saved=localStorage.getItem('codex-webui-model'),selection=selectModelState(state.models,saved);state.selectedModel=selection.model;
  updateEfforts(selection.effort);syncModelLabel();renderModelMenuMain();
}
function chooseModel(model,keepOpen=false){const previous=$('#effortSelect').value;state.selectedModel=model;if(!state.active)localStorage.setItem('codex-webui-model',model);updateEfforts(previous);syncModelLabel();desk.save();if(keepOpen)renderModelMenuMain();else closeModelMenu();toast(`Model: ${modelDisplay(selectedModel())}`)}
function syncModelLabel(){const model=selectedModel();$('#modelLabel').textContent=modelDisplay(model,true);$('#effortLabel').textContent=reasoningLabel($('#effortSelect').value)}
function updateEfforts(preferred){
  const model=selectedModel(),effort=$('#effortSelect');effort.innerHTML='';
  const supported=model?.supportedReasoningEfforts||[{reasoningEffort:'medium'}],values=supported.map(item=>item.reasoningEffort).filter(Boolean),saved=localStorage.getItem(`codex-webui-effort:${state.selectedModel}`),selected=[saved,preferred,model?.defaultReasoningEffort,values[0],'medium'].find(value=>values.includes(value))||'medium';
  for(const value of values.length?values:['medium']){const option=document.createElement('option');option.value=value;option.textContent=value;option.selected=value===selected;effort.append(option)}
  $('#effortLabel').textContent=reasoningLabel(effort.value);
}
function contextUsageValue(tokenUsage){const contextWindow=Number(tokenUsage?.modelContextWindow),totalTokens=Number(tokenUsage?.last?.totalTokens);if(!Number.isFinite(contextWindow)||contextWindow<=0||!Number.isFinite(totalTokens)||totalTokens<0)return null;const usedTokens=Math.min(totalTokens,contextWindow),percent=usedTokens/contextWindow*100;return Number.isFinite(percent)?{percent,usedTokens,contextWindow,remainingTokens:Math.max(contextWindow-usedTokens,0)}:null}
function renderContextUsage(){desk.tokens();const indicator=$('#contextUsage'),usage=state.active?.id?contextUsageValue(state.tokenUsage.get(state.active.id)):null;if(!indicator)return;if(!usage){indicator.hidden=true;indicator.removeAttribute('data-tooltip');return}const percent=Math.max(0,Math.min(usage.percent,100)),rounded=Math.round(percent),remaining=Math.max(0,100-rounded),usedThousands=Math.round(usage.usedTokens/1000),windowThousands=Math.round(usage.contextWindow/1000),status=rounded>=50?`${rounded}% full`:`${rounded}% used (${remaining}% left)`;indicator.hidden=false;indicator.style.setProperty('--context-percent',String(percent));indicator.setAttribute('aria-label',`Context usage: ${rounded}%`);indicator.dataset.tooltip=`Context window:\n${status}\n${usedThousands}k / ${windowThousands}k tokens used`}
function menuTitle(text,back=false){return `<div class="model-menu-title-row">${back?`<button type="button" class="model-menu-back" id="modelMenuBack" aria-label="Back">${codexIcon('chevronLeft')}</button>`:''}<div class="model-menu-title">${escapeHtml(text)}</div></div>`}
function renderModelMenuMain(){const menu=$('#modelMenu'),model=selectedModel(),effort=$('#effortSelect');menu.innerHTML=`<div class="model-menu-view model-menu-view-main">${menuTitle('Reasoning')}<div class="model-menu-list" data-model-menu-efforts></div><div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span>Model</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon('chevronRight')}</button></div>`;const list=menu.querySelector('[data-model-menu-efforts]');for(const option of effort.options){const button=document.createElement('button');button.type='button';button.className='model-effort-row';button.dataset.value=option.value;button.setAttribute('aria-checked',String(option.selected));button.innerHTML=`<span>${escapeHtml(reasoningLabel(option.value))}</span><span class="model-check">${option.selected?codexIcon('check'):''}</span>`;button.onclick=()=>chooseEffort(option.value);list.append(button)}menu.querySelector('#modelSubmenuButton').onclick=renderModelSubmenu}
function renderModelSubmenu(){const menu=$('#modelMenu');menu.innerHTML=`<div class="model-menu-view model-menu-view-models">${menuTitle('Model',true)}<div class="model-menu-list model-list"></div></div>`;menu.querySelector('#modelMenuBack').onclick=renderModelMenuMain;const list=menu.querySelector('.model-list');for(const model of state.models){const button=document.createElement('button');button.type='button';button.className='model-option';button.role='menuitemradio';button.dataset.model=model.model;button.setAttribute('aria-checked',String(model.model===state.selectedModel));button.innerHTML=`<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.description?`<small>${escapeHtml(model.description)}</small>`:''}</span><span class="model-check">${model.model===state.selectedModel?codexIcon('check'):''}</span>`;button.onclick=()=>chooseModel(model.model);list.append(button)}}
function chooseEffort(value){const effort=$('#effortSelect');if(![...effort.options].some(option=>option.value===value))return;effort.value=value;$('#effortLabel').textContent=reasoningLabel(value);if(!state.active)localStorage.setItem(`codex-webui-effort:${state.selectedModel}`,value);desk.save();closeModelMenu();toast(`Reasoning: ${reasoningLabel(value)}`)}
function openModelMenu(view='main'){if(view==='models')renderModelSubmenu();else renderModelMenuMain();$('#modelMenu').hidden=false;$('#modelButton').setAttribute('aria-expanded','true')}
function toggleModelMenu(){const menu=$('#modelMenu');if(menu.hidden)openModelMenu();else closeModelMenu()}
function closeModelMenu(){const menu=$('#modelMenu');menu.hidden=true;$('#modelButton').setAttribute('aria-expanded','false')}
const permissionModes={
  default:{kind:'legacy',label:'Ask for approval',description:'Always ask for permission before editing external files or using the internet',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write'},
  'guardian-approvals':{kind:'legacy',label:'Approve for me',description:'Only ask for actions detected as potentially unsafe',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write'},
  'full-access':{kind:'legacy',label:'Full access',description:'Unrestricted access to the internet and any file on your computer',icon:'terminal',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access'},
};
const PERMISSION_PROFILE_PREFIX='profile:';
const RESERVED_PERMISSION_PROFILE_IDS=new Set(['default','guardian-approvals','full-access','custom']);
function permissionProfileCwd(){if(state.projectless)return null;const path=state.active?.cwd||state.workspaceContext?.cwd||localStorage.getItem('codex-webui-project')||state.config.defaultCwd||null;return typeof path==='string'&&path.startsWith('~')?state.config.home+path.slice(1):path}
function permissionProfileId(mode=state.permissionMode){return String(mode||'').startsWith(PERMISSION_PROFILE_PREFIX)?String(mode).slice(PERMISSION_PROFILE_PREFIX.length):null}
function autoReviewSupported(){return state.account?.type==='chatgpt'}
function permissionModeDefinition(mode=state.permissionMode){if(permissionModes[mode])return{mode,...permissionModes[mode]};const profileId=permissionProfileId(mode),profile=profileId&&state.permissionProfiles.find(item=>item.id===profileId);return profile?{kind:'profile',mode,profileId,label:profile.id,description:profile.description||'Custom permission profile',icon:'file',allowed:profile.allowed!==false}:null}
function permissionModeAvailable(mode=state.permissionMode){const selected=permissionModeDefinition(mode);if(!selected||selected.allowed===false)return false;if(mode==='guardian-approvals')return autoReviewSupported();if(mode==='full-access')return state.permissionVisibility.fullAccess;return true}
function normalizePermissionMode(){if(permissionModeAvailable())return;state.permissionMode='default';localStorage.setItem('codex-webui-permission-mode','default')}
function selectedPermission(){normalizePermissionMode();return permissionModeDefinition()||{mode:'default',...permissionModes.default}}
function setPermissionProfiles(profiles=[]){const seen=new Set;state.permissionProfiles=(Array.isArray(profiles)?profiles:[]).flatMap(profile=>{if(!profile||typeof profile.id!=='string')return[];const id=profile.id.trim(),key=id.toLocaleLowerCase();if(!id||id.startsWith(':')||RESERVED_PERMISSION_PROFILE_IDS.has(key)||seen.has(key))return[];seen.add(key);return[{id,description:typeof profile.description==='string'?profile.description:'',allowed:profile.allowed!==false}]});normalizePermissionMode();syncPermissionControl()}
async function loadPermissionProfiles(){if(!state.connected)return;const requestId=permissionProfileRequestGate.next();try{const result=await rpc('permissionProfile/list',{cwd:permissionProfileCwd(),limit:100});if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles(result.data||[])}catch{if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles([])}}
function permissionThreadPolicy(){const selected=selectedPermission();if(selected.kind==='profile')return{permissions:selected.profileId};return{approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandbox:selected.sandbox}}
function permissionTurnPolicy(cwd){const selected=selectedPermission();if(selected.kind==='profile')return{permissions:selected.profileId,approvalPolicy:null,approvalsReviewer:null};const sandboxPolicy=selected.sandbox==='danger-full-access'?{type:'dangerFullAccess'}:{type:'workspaceWrite',writableRoots:cwd?[cwd]:[],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false};return{permissions:null,approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandboxPolicy}}
function renderPermissionMenu(){const list=$('#permissionOptions');if(!list)return;list.innerHTML='';const modes=['default'];if(autoReviewSupported())modes.push('guardian-approvals');if(state.permissionVisibility.fullAccess)modes.push('full-access');for(const profile of state.permissionProfiles)modes.push(`${PERMISSION_PROFILE_PREFIX}${profile.id}`);for(const mode of modes){const option=permissionModeDefinition(mode);if(!option)continue;const checked=mode===state.permissionMode,button=document.createElement('button');button.type='button';button.className='permission-option';button.dataset.permissionMode=mode;button.role='menuitemradio';button.disabled=option.allowed===false;button.setAttribute('aria-checked',String(checked));const description=option.allowed===false?'Not allowed by managed settings':option.description;button.innerHTML=`<span class="permission-option-icon">${codexIcon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel||option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked?codexIcon('check'):''}</span>`;button.onclick=()=>choosePermissionMode(mode);list.append(button)}}
function syncPermissionSettings(){const autoRow=$('#settingsAutoReviewRow'),autoToggle=$('#settingsAutoReviewToggle'),fullToggle=$('#settingsFullAccessToggle');if(autoRow)autoRow.hidden=true;if(autoToggle)autoToggle.checked=autoReviewSupported();if(fullToggle)fullToggle.checked=state.permissionVisibility.fullAccess;syncTaskNotifySettings()}
const TASK_NOTIFY_STORAGE_KEY='codex-webui-task-notify';
function taskNotifyEnabled(){return localStorage.getItem(TASK_NOTIFY_STORAGE_KEY)!=='false'}
function syncTaskNotifySettings(){const toggle=$('#settingsTaskNotifyToggle');if(toggle)toggle.checked=taskNotifyEnabled()&&Notification.permission!=='denied'}
async function setTaskNotifyEnabled(enabled){const on=Boolean(enabled);localStorage.setItem(TASK_NOTIFY_STORAGE_KEY,String(on));if(on&&'Notification'in window&&Notification.permission==='default'){try{await Notification.requestPermission()}catch{}}syncTaskNotifySettings();if(on&&Notification.permission==='denied')toast(t('Browser notifications are blocked'))}
function maybeNotifyTaskCompleted(p){if(!taskNotifyEnabled())return;if(!('Notification'in window)||Notification.permission!=='granted')return;if(document.hasFocus()&&!document.hidden)return;const thread=state.threads.find(x=>x.id===p.threadId),title=thread?.name||t('Task completed');try{new Notification(t('Task completed'),{body:title,tag:`codex-turn-${p.turn?.id||Date.now()}`})}catch{}}
function requestTaskNotifyPermission(){if(taskNotifyEnabled()&&'Notification'in window&&Notification.permission==='default')Notification.requestPermission().catch(()=>{})}
function syncPermissionControl(){normalizePermissionMode();const selected=selectedPermission();$('#modeButton .control-label').textContent=t(state.planMode?'Plan mode':selected.label);$('#modeButton').classList.toggle('active',state.planMode||state.permissionMode!=='default');$('#modeButton').classList.toggle('elevated',selected.mode==='full-access');if($('#settingsPermissionValue'))$('#settingsPermissionValue').textContent=t(selected.label);syncPermissionSettings();renderPermissionMenu()}
function setPermissionMode(mode){if(!permissionModeAvailable(mode))return;const selected=permissionModeDefinition(mode);state.permissionMode=mode;localStorage.setItem('codex-webui-permission-mode',mode);syncPermissionControl();closePermissionMenu();toast(selected.label)}
function setPermissionVisibility(kind,enabled){state.permissionVisibility[kind]=Boolean(enabled);localStorage.setItem(kind==='autoReview'?'codex-webui-permission-auto-review':'codex-webui-permission-full-access',String(Boolean(enabled)));normalizePermissionMode();syncPermissionControl()}
function openPermissionMenu(){closeModelMenu();syncPermissionControl();$('#permissionMenu').hidden=false;$('#modeButton').setAttribute('aria-expanded','true')}
function closePermissionMenu(){const menu=$('#permissionMenu');menu.hidden=true;$('#modeButton').setAttribute('aria-expanded','false')}
function togglePermissionMenu(){if($('#permissionMenu').hidden)openPermissionMenu();else closePermissionMenu()}
function choosePermissionMode(mode){closePermissionMenu();if(mode==='full-access'&&state.permissionMode!=='full-access'){pendingFullAccessAction='select';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal();return}setPermissionMode(mode)}
let folderListRequest=0;
async function loadFolders(path=folderBrowse.path){const list=$('#folderList'),request=++folderListRequest,finish=beginPending(list);list.innerHTML='<div class="list-state inline-pending">Loading folders…</div>';try{const response=await fetch(`/api/folders?path=${encodeURIComponent(path)}`),data=await response.json();if(request!==folderListRequest)return;if(!response.ok)throw new Error(data.error||'Cannot browse folder');folderBrowse={path:data.path,parent:data.parent,selected:data.path};$('#folderPathInput').value=data.path;$('#folderSelection').textContent=data.path;$('#folderConfirm').disabled=false;$('#folderUp').disabled=!data.parent;list.innerHTML='';for(const folder of data.folders){const b=document.createElement('button');b.type='button';b.className='folder-item';b.innerHTML=`${icons.file}<span>${escapeHtml(folder.name)}</span>`;b.ondblclick=()=>loadFolders(folder.path);b.onclick=()=>{folderBrowse.selected=folder.path;$('#folderSelection').textContent=folder.path;$('#folderConfirm').disabled=false;list.querySelectorAll('.folder-item').forEach(x=>x.classList.remove('selected'));b.classList.add('selected')};list.append(b)}if(!data.folders.length)list.innerHTML='<div class="list-state">No subfolders</div>'}catch(e){if(request===folderListRequest)list.innerHTML=`<div class="list-state">${escapeHtml(e.message)}</div>`}finally{finish()}}
function openFolderPicker(){const dialog=$('#folderDialog');folderBrowse.selected=null;dialog.showModal();loadFolders(state.projectless?(state.config.defaultCwd||'~/projects'):($('#projectPath').textContent||'~/projects'));$('#projectlessOption').classList.toggle('selected',state.projectless)}
async function syncWorkspaceContext(path){const requestId=workspaceContextRequestGate.next();try{const response=await fetch(`/api/workspace/context?cwd=${encodeURIComponent(path)}`,{cache:'no-store'}),context=await response.json();if(!response.ok)throw new Error(context.error||'Workspace context unavailable');if(!workspaceContextRequestGate.isCurrent(requestId)||state.projectless)return;state.workspaceContext=context;if(!state.active)showEmpty()}catch{if(workspaceContextRequestGate.isCurrent(requestId)&&!state.projectless){state.workspaceContext={cwd:path,project:path.split('/').filter(Boolean).at(-1)||path,environment:'Local',branch:'No branch'};if(!state.active)showEmpty()}}}
function syncProjectControl(){const button=$('#composerProjectButton'),label=$('#composerProjectLabel');button.hidden=Boolean(state.active);label.textContent=state.projectless?'Tasks':($('#projectName').textContent||'Project')}
function refreshComposerPlaceholder(){const followUpType=state.active?(state.active.source==='cloud'?'cloud':'local'):undefined;$('#prompt').placeholder=resolveComposerPlaceholder({followUpType,composerMode:state.composerMode,cloudStartingState:state.cloudStartingState,isBackgroundSubagentsPanelVisible:state.backgroundAgentsVisible,isGoalModeActive:state.goalMode,isPlanModeActive:state.planMode,placeholderText:state.placeholderText,isHome:!state.active})}
function setWorkspace(path){const name=path.split('/').filter(Boolean).at(-1)||path,resolved=path.replace(/^~/,state.config.home);workspaceContextRequestGate.next();state.projectless=false;state.workspaceContext={cwd:resolved,project:name,environment:'Local',branch:null};$('#projectPath').textContent=shortPath(path);$('#projectName').textContent=name;localStorage.setItem('codex-webui-project',path);syncProjectControl();if(!state.active){renderThreadPath(resolved);showEmpty()}if(!$('#summaryPanel').hidden)syncSummaryPanel();syncWorkspaceContext(resolved);if(state.connected)loadPermissionProfiles();renderSideFiles()}
function setProjectless(){workspaceContextRequestGate.next();state.projectless=true;state.workspaceContext=null;$('#projectPath').textContent='~';$('#projectName').textContent=t('Tasks');localStorage.setItem('codex-webui-project','~');syncProjectControl();if(!state.active){renderThreadPath();showEmpty()}if(!$('#summaryPanel').hidden)syncSummaryPanel();if(state.connected)loadPermissionProfiles();renderSideFiles()}
function resetReviewState(){state.turnDiffs.clear();state.activeReview=null;reviewPatchState='undo';$('#reviewTab').hidden=true;if(!$('#reviewPanelContent').hidden)setSidePanelView('launcher','New tab');renderChanges()}
function clearConversationRuntime(){
  stopHistoryAnchor();
  clearHistoryControls();
  historyScrollTop=0;
  artifactMenu.reset();
  if(!$('#artifactPanel').hidden)$('#artifactList').textContent=t('No artifacts yet');
  followLatest(true);state.agentFamily=null;
  state.items.clear();state.turns.clear();state.activities.clear();state.activityItems.clear();state.sideTasks.clear();summarySteps='';summaryLinks.clear();updateSummary();state.dividers.clear();state.requestCards.clear();renderSideTasks()}
function rememberActiveThread(id){if(id)localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY,String(id));else localStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY)}
function startNewTask(){
  const wasReading=Boolean(state.active||$('#conversation').getAttribute('aria-busy')==='true');
  setMobileSidebarOpen(false);
  resetActiveThreadSync();beginComposerDraft();setActiveTurnId('');rememberActiveThread(null);state.active=null;desk.enter();state.composerMentions=[];state.turnWindow=null;clearConversationRuntime();state.changes.clear();resetReviewState();closeComposerAutocomplete();$('#threadTitle').textContent=t('New task');renderThreadPath(state.projectless?'':state.workspaceContext?.cwd||$('#projectPath').textContent);restoreComposerDraft();setPlanMode(false);syncProjectControl();renderContextTray();renderContextUsage();resizePrompt();if(!$('#summaryPanel').hidden)syncSummaryPanel();showEmpty();if(wasReading)revealScene($('#conversation'),'back');renderThreads();renderSideFiles();$('#prompt').focus()
}
function useSelectedFolder(){if(!folderBrowse.selected)return;setWorkspace(folderBrowse.selected);$('#folderDialog').close();startNewTask()}
function useProjectless(){setProjectless();$('#folderDialog').close();startNewTask()}
function titleOf(thread){return (thread.name||thread.preview||t('Untitled')).replace(/\s+/g,' ').trim().slice(0,110)}
function shortPath(path=''){const home=state.config.home;return home&&path.startsWith(home)?'~'+path.slice(home.length):path}
function withSidebarProject(thread){
  if(!thread.projectId&&(thread.projectless||thread.workspaceKind==='projectless'))return {...thread,sidebarProject:undefined};
  if(thread.sidebarProject)return thread;
  const match=state.threads.find(item=>item.sidebarProject&&(thread.projectId
    ? item.sidebarProject.id===thread.projectId
    : thread.cwd&&!item.projectId&&item.cwd===thread.cwd));
  return match?{...thread,sidebarProject:match.sidebarProject}:thread;
}
function addStartedThread(thread){
  const index=state.threads.findIndex(item=>item.id===thread.id);
  const existing=index<0?null:state.threads.splice(index,1)[0];
  const started=withSidebarProject({...existing,...thread});
  state.threads.unshift(started);
  threadListSignature='';
  return started;
}
function sidebarProjectKey(thread={}){
  if(thread.sidebarProject)return 'project:'+thread.sidebarProject.id;
  return thread.projectless||thread.workspaceKind==='projectless'||!thread.cwd?'__tasks__':String(thread.cwd).replace(/\/+$/,'')}
function sidebarProjectName(key){if(key==='__tasks__')return'Tasks';if(key===state.config.home)return'Home';return key.split('/').filter(Boolean).at(-1)||key}
function currentSidebarProjectKey(){
  if(state.active)return sidebarProjectKey(state.active);
  if(state.projectless)return '__tasks__';
  const cwd=String(state.workspaceContext?.cwd||$('#projectPath').textContent||'').replace(/^~/,state.config.home).replace(/\/+$/,'');
  const current=state.threads.find(thread=>thread.cwd===cwd&&thread.sidebarProject);
  return current?sidebarProjectKey(current):cwd;
}
function saveSidebarProjectExpansion(){localStorage.setItem(SIDEBAR_PROJECT_EXPANSION_KEY,JSON.stringify(sidebarProjectExpansion))}
async function deleteThread(thread){
  if(!thread?.id)return;
  const title=titleOf(thread);
  if(!confirm(t('Delete “{title}”? This permanently deletes the thread and its descendants.',{title})))return;
  try{
    await rpc('thread/delete',{threadId:thread.id});
    desk.forget(thread.id);const wasActive=state.active?.id===thread.id;
    state.threads=state.threads.filter(item=>item.id!==thread.id);
    await refreshThreadList();
    if(wasActive)startNewTask();else renderThreads();
    toast(t('Thread deleted'));
  }catch(error){console.error('Could not delete thread',error);toast(t('Could not delete thread'))}
}
function syncThreadWorkingRow(row,status){
  if(!row)return;
  const waiting=status?.activeFlags?.some(flag=>flag==='waitingOnApproval'||flag==='waitingOnUserInput');
  const working=status?.type==='active'&&!waiting;
  row.querySelector('.thread-working-spinner').hidden=!working;
  if(working)row.setAttribute('aria-description',t('Working'));
  else row.removeAttribute('aria-description');
}
function updateSidebarThreadActivity(method,params){
  const threadId=params.threadId||state.active?.id;
  if(!threadId)return;
  const turnId=params.turn?.id;
  let status=params.status;
  if(method==='turn/started'){
    if(turnId)sidebarActiveTurns.set(threadId,turnId);
    status={type:'active'};
  }else if(method==='turn/completed'){
    const active=sidebarActiveTurns.get(threadId);
    if(turnId&&active&&turnId!==active)return;
    sidebarActiveTurns.delete(threadId);
    status={type:'idle'};
  }else if(status?.type!=='active'){
    sidebarActiveTurns.delete(threadId);
  }
  if(!status)return;
  const index=state.threads.findIndex(item=>item.id===threadId);
  if(index>=0)state.threads[index]={...state.threads[index],status};
  syncThreadWorkingRow(document.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`),status);
  threadListSignature='';
}
const messageTimes=new Map();
const visibleChats=new Set();
let timeRefresh;
function paintMessageTime(row){
  const ms=messageTimes.get(row.dataset.id);
  if(!ms)return;
  const date=new Date(ms),time=row.querySelector('time');
  time.dateTime=date.toISOString();
  time.title=date.toLocaleString();
  const age=formatAge(ms);
  if(time.textContent!==age)time.textContent=age;
}
function recordMessageTime(id,ms){
  if(!id||!Number.isFinite(ms)||ms<=(messageTimes.get(id)||0)||ms>8640000000000000)return;
  messageTimes.set(id,ms);
  const row=$('#threadList').querySelector('.thread-item[data-id="'+CSS.escape(id)+'"]');
  if(row)paintMessageTime(row);
}
async function refreshMessageTimes(){
  const rows=[...visibleChats];
  for(let i=0;i<rows.length;i+=40){
    const ids=rows.slice(i,i+40).map(row=>row.dataset.id);
    try{
      const times=await rpc('host/messageTimes',{ids});
      for(const id of ids)recordMessageTime(id,times?.[id]);
    }catch{ /* Keep the last known time while reconnecting. */ }
  }
}
const chatVisibility=new IntersectionObserver(entries=>{
  for(const entry of entries){
    if(entry.isIntersecting&&entry.target.isConnected)visibleChats.add(entry.target);
    else visibleChats.delete(entry.target);
  }
  clearTimeout(timeRefresh);
  timeRefresh=setTimeout(refreshMessageTimes,120);
},{root:$('.sidebar-scroll')});
setInterval(()=>{if(!document.hidden)for(const row of visibleChats)paintMessageTime(row)},30000);
function renderThreads(){
  const scroller=$('.sidebar-scroll'),position=scroller.scrollTop;
  chatVisibility.disconnect();
  visibleChats.clear();
  const list=$('#threadList'),q=$('#threadSearch').value.trim().toLowerCase(),groups=new Map;
  const focused=list.contains(document.activeElement)?document.activeElement:null;
  const rowId=focused?.closest('.thread-item')?.dataset.id,wasDelete=focused?.classList.contains('thread-delete');
  const groupKey=focused?.closest('.sidebar-project-row')?.parentElement?.dataset.project;
  list.innerHTML='';
  for(const thread of desk.threads(q)){if(q&&!thread.matched&&!titleOf(thread).toLowerCase().includes(q)&&!thread.cwd?.toLowerCase().includes(q)&&!thread.sidebarProject?.name?.toLowerCase().includes(q))continue;const key=desk.pins.has(thread.id)?'__pins__':sidebarProjectKey(thread),group=groups.get(key)||{key,name:key==='__pins__'?t('Pinned'):thread.sidebarProject?.name,threads:[],recency:0};group.threads.push(thread);group.recency=Math.max(group.recency,Number(thread.recencyAt||thread.updatedAt)||0);groups.set(key,group)}
  const currentKey=currentSidebarProjectKey(),ordered=[...groups.values()].sort((a,b)=>(a.key==='__pins__'?-1:b.key==='__pins__'?1:a.key===currentKey?-1:b.key===currentKey?1:b.recency-a.recency));
  for(const group of ordered){const containsActive=group.threads.some(thread=>thread.id===state.active?.id),expanded=Boolean(q)||(Object.hasOwn(sidebarProjectExpansion,group.key)?sidebarProjectExpansion[group.key]:containsActive||group.key==='__pins__'||group.key===currentKey),section=document.createElement('section');section.className='sidebar-project-group';section.dataset.project=group.key;const heading=document.createElement('button');heading.type='button';heading.className='sidebar-project-row';heading.setAttribute('aria-expanded',String(expanded));heading.title=group.name||(group.key==='__tasks__'?t('Tasks'):shortPath(group.key));heading.innerHTML=`${codexIcon(group.key==='__tasks__'?'messageSquare':'folderOpen')}<span>${escapeHtml(group.name||sidebarProjectName(group.key))}</span>${codexIcon('chevronRight','sidebar-project-chevron')}`;section.append(heading);const threads=document.createElement('div');threads.className='sidebar-project-threads'+(expanded?' expanded':'');threads.setAttribute('aria-hidden',String(!expanded));threads.style.setProperty('--sidebar-thread-count',String(group.threads.length));heading.onclick=()=>{const next=heading.getAttribute('aria-expanded')!=='true';sidebarProjectExpansion[group.key]=next;saveSidebarProjectExpansion();heading.setAttribute('aria-expanded',String(next));threads.setAttribute('aria-hidden',String(!next));threads.classList.toggle('expanded',next)};for(const thread of group.threads){const row=document.createElement('div');row.className='thread-item'+(state.active?.id===thread.id?' active':'');row.dataset.id=thread.id;row.title=[titleOf(thread),shortPath(thread.cwd)].filter(Boolean).join(' — ');row.setAttribute('role','button');row.tabIndex=0;const name=document.createElement('span');name.className='thread-name';name.textContent=titleOf(thread);if(q&&thread.snippet){const part=document.createElement('small');part.textContent=thread.snippet;name.append(part);row.classList.add('lx-hit');row.title=thread.snippet}const meta=document.createElement('span');meta.className='thread-meta';const time=document.createElement('time');meta.append(time);const remove=document.createElement('button');remove.type='button';remove.className='thread-delete';remove.title=t('Chat menu');remove.setAttribute('aria-label',t('Chat menu: {title}',{title:titleOf(thread)}));remove.textContent='•••';remove.onkeydown=event=>event.stopPropagation();remove.onclick=event=>{event.stopPropagation();extra.chat(thread,remove)};const spinner=document.createElement('span');spinner.className='turn-working-spinner thread-working-spinner';spinner.setAttribute('aria-hidden','true');row.append(meta,name,remove,spinner);paintMessageTime(row);chatVisibility.observe(row);syncThreadWorkingRow(row,thread.status);const open=()=>{openThread(thread.id,thread)};row.onclick=event=>{if(event.target.closest('.thread-delete'))return;open()};row.onkeydown=event=>{if(event.target.closest('.thread-delete'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();open()}};threads.append(row)}section.append(threads);list.append(section)}
  if(!list.children.length)list.innerHTML='<div class="list-state">No matching tasks</div>';
  // List refresh and the navigation paint replace rows. Keep keyboard focus on its logical target.
  const restore=rowId?list.querySelector(`.thread-item[data-id="${CSS.escape(rowId)}"]${wasDelete?' .thread-delete':''}`):
    groupKey?list.querySelector(`[data-project="${CSS.escape(groupKey)}"] > .sidebar-project-row`):null;
  restore?.focus({preventScroll:true});
  scroller.scrollTop=position;
}
const pendingThreadSubscriptions = new Set();
async function subscribeToLoadedThread(thread) {
  if (!thread?.id || !['idle', 'active'].includes(thread.status?.type)
      || pendingThreadSubscriptions.has(thread.id)) return;
  pendingThreadSubscriptions.add(thread.id);
  try {
    // Subscribe to the existing server-side thread so pending desktop
    // approval requests reach the browser without starting a second writer.
    await rpc('thread/resume', {threadId: thread.id, excludeTurns: true});
  } catch (error) {
    console.warn('Could not subscribe to the loaded Codex thread', error.message);
  } finally {
    pendingThreadSubscriptions.delete(thread.id);
  }
}
function conversationNotice(message, kind) {
  const node=document.createElement('div');
  node.className='list-state conversation-loading conversation-notice';
  node.dataset.notice=kind;
  node.setAttribute('role','status');
  const label=document.createElement('span');
  label.dataset.i18nUi='';
  label.textContent=message;
  if(kind==='pending'){
    const shape=document.createElement('span');
    shape.className='conversation-skeleton';
    shape.setAttribute('aria-hidden','true');
    shape.innerHTML='<i></i><i></i><i></i>';
    node.append(shape);
  }
  node.append(label);
  return node;
}
function finishConversationRead() {
  const root=$('#conversation');
  endPending(root);
  root.querySelector(':scope > [data-notice=pending]')?.remove();
  $('#threadReadHint').hidden=true;
}
function prepareThread(summary) {
  beginComposerDraft();
  setActiveTurnId('');
  state.active=summary;desk.restore();$('#lxQueue').replaceChildren();restoreComposerDraft();
  state.composerMentions=[];
  state.turnWindow=null;
  clearConversationRuntime();
  state.changes.clear();
  resetReviewState();
  closeComposerAutocomplete();
  renderContextTray();
  renderContextUsage();
  $('#conversation').replaceChildren();
}
function paintReadHistory(thread,root){
  // When a live update beats the snapshot, keep its DOM, latest text and approvals.
  // Fill missing history, then put historical turns before newer, live-only turns.
  const alreadyLive=root.querySelector('.turn')?new Set(state.items.keys()):null;
  for(const turn of thread.turns||[])renderTurn(turn,root,alreadyLive);
  if(alreadyLive){
    const order=new Map((thread.turns||[]).map((turn,index)=>[turn.id,index]));
    const rank=node=>order.get(node.dataset.userTurnId||node.dataset.turnId)??Infinity;
    const nodes=[...root.children],sorted=[...nodes].sort((a,b)=>rank(a)-rank(b));
    let cursor=root.firstElementChild;
    for(const node of sorted){if(node===cursor)cursor=cursor.nextElementSibling;else root.insertBefore(node,cursor)}
  }
  syncConversationQuestions(root);
  if(!root.children.length)root.append(conversationNotice('No conversation history loaded. Send a message to continue.','empty'));
  if(!alreadyLive)syncTurnRuntime(thread.turns?.at(-1));
  renderPendingApprovals();
}

async function historyPage(threadId, cursor = null) {
  const page = await rpc('thread/turns/list', {
    threadId, cursor, limit: DEFAULT_TURN_PAGE_SIZE, sortDirection: 'desc', itemsView: 'full'
  });
  if (!Array.isArray(page.data) || (page.nextCursor && page.nextCursor === cursor)) {
    throw new Error('Invalid conversation page');
  }
  return { turns: page.data.slice().reverse(), nextCursor: page.nextCursor };
}

async function readOpeningPage(threadId) {
  const [metadata, page] = await Promise.all([
    rpc('thread/read', {threadId, includeTurns: false}),
    historyPage(threadId).catch(error => {
      if (error.silentTransportSwitch) throw error;
      return null;
    })
  ]);
  if (!page?.turns.length && metadata.thread.turns?.length) return metadata;
  if (!page) return rpc('thread/read', {threadId, includeTurns: true});
  return {thread: {...metadata.thread, turns: page.turns}, nextCursor: page.nextCursor};
}

function addHistoryControl(threadId, cursor) {
  if (!cursor) return;
  const button = document.createElement('button');
  button.className = 'load-older';
  button.type = 'button';
  const history = {threadId, cursor, button, controls: [button], retryRequired: false};
  state.turnWindow = history;
  $('#conversation').prepend(button);
  for (const target of ['#changeList', '#sideTaskList', '#summarySideTasks','#artifactList']) {
    const notice = document.createElement('div');
    notice.className = 'history-scope';
    notice.innerHTML = '<span>Only loaded messages are included.</span><button type="button"></button>';
    history.controls.push(notice.querySelector('button'));
    $(target).before(notice);
  }
  for (const control of history.controls) control.onclick = () => loadOlderTurns(history);
  setHistoryLoading(history, false);
}

function setHistoryLoading(history, loading) {
  for (const control of history.controls) {
    control.disabled = loading;
    control.textContent = loading ? 'Loading earlier messages…' : 'Load earlier messages';
  }
}

function clearHistoryControls() {
  document.querySelectorAll('.history-scope').forEach(node => node.remove());
}

let historyAnchor = null;
function stopHistoryAnchor() {
  historyAnchor?.observer.disconnect();
  historyAnchor = null;
}

function preserveHistoryAnchor(root, anchor, images) {
  if (historyAnchor && root.scrollTop === historyAnchor.scrollTop) {
    for (const image of images) historyAnchor.observer.observe(image);
    return historyAnchor.restore;
  }
  stopHistoryAnchor();
  if (!anchor) return;
  const scale = Number(getComputedStyle(document.documentElement).zoom)||1;
  const offset = () => (anchor.getBoundingClientRect().top - root.getBoundingClientRect().top)/scale;
  const top = offset();
  const restore = () => {
    root.scrollTop += offset() - top;
    if (historyAnchor) historyAnchor.scrollTop = root.scrollTop;
  };
  if (images.length) {
    const observer = new ResizeObserver(() => {
      if (historyAnchor?.observer === observer && root.scrollTop === historyAnchor.scrollTop) restore();
    });
    historyAnchor = {observer, restore, scrollTop: root.scrollTop};
    for (const image of images) observer.observe(image);
  }
  return restore;
}

function prependHistory(turns, history, nextCursor) {
  const {button} = history;
  const root = $('#conversation'), anchor = button.nextElementSibling;
  const staging = document.createElement('div');
  staging.hidden = true;
  root.prepend(staging);
  const review = state.activeReview, newerReviews = state.turnDiffs;
  state.turnDiffs = new Map();
  const changes = new Map(state.changes), newerTasks = state.sideTasks;
  state.sideTasks = new Map();
  try {
    for (const turn of turns) renderTurn(turn, staging);
    const restore = preserveHistoryAnchor(root, anchor, staging.querySelectorAll('img'));
    button.after(...staging.childNodes);
    syncConversationQuestions(root);
    state.active.turns.unshift(...turns);
    history.cursor = nextCursor;
    if (!nextCursor) {
      button.remove();
      clearHistoryControls();
      state.turnWindow = null;
    }
    restore?.();
  } finally {
    staging.remove();
    for (const [path, change] of changes) state.changes.set(path, change);
    for (const [id, newer] of newerTasks) {
      const task = state.sideTasks.get(id);
      if (!task) state.sideTasks.set(id, newer);
      else {
        for (const [key, value] of Object.entries(newer)) {
          if (value !== '' && value != null) task[key] = value;
        }
      }
    }
    if (newerTasks.size) renderSideTasks();
    for (const [id, diff] of newerReviews) state.turnDiffs.set(id, diff);
    if (review) state.activeReview = review;
    renderChanges();
  }
}

async function loadOlderTurns(history) {
  const {threadId, cursor, button} = history;
  const current = () => state.turnWindow === history && threadId === state.active?.id;
  if (button.disabled || !current()) return;
  setHistoryLoading(history, true);
  try {
    const page = await historyPage(threadId, cursor);
    if (!current()) return;
    const known = new Set(state.active.turns.map(turn => turn.id));
    const older = page.turns.filter(turn => !known.has(turn.id) && !state.turns.has(turn.id));
    prependHistory(older, history, page.nextCursor);
    history.retryRequired = false;
  } catch (error) {
    if (!current()) return;
    history.retryRequired = true;
    if (!error.silentTransportSwitch) toast(t('Could not load earlier messages'));
  } finally {
    setHistoryLoading(history, false);
  }
}

let historyScrollTop = 0, readingHistory = false;
function followLatest(follow){
  readingHistory=!follow;
  $('#jumpLatest').hidden=follow;
}
const conversation=$('#conversation');
const artifactMenu=artifacts({conversation,panel:$('#artifactPanel'),list:$('#artifactList'),previewPath,t,
  showSource(node){
    if(overlayPanelsEnabled())setSidePanelOpen(false,false);
    const group=node.closest('[data-agent-activity-group]');
    if(group){
      const timeline=group.closest('[data-turn-id]');
      if(timeline&&!timeline.classList.contains('turn-activity-expanded')&&node.classList.contains('turn-activity-success')){
        state.dividers.get(timeline.dataset.turnId)?.querySelector('.turn-activity-toggle')?.click();
      }
      setActivityGroupOpen(group,true);
    }
    followLatest(false);
    (node.getClientRects().length?node:state.turns.get(node.closest('[data-turn-id]')?.dataset.turnId))?.scrollIntoView({block:'center'});
  }
});
$('#jumpLatest').onclick=()=>{
  stopHistoryAnchor();
  followLatest(true);
  conversation.scrollTop=conversation.scrollHeight;
};
conversation.addEventListener('wheel',event=>{
  if(event.deltaY<0&&conversation.scrollTop>0&&event.target.closest('pre,textarea,.activity-output')===null)followLatest(false);
},{passive:true});
let touchY;
conversation.addEventListener('touchstart',e=>{touchY=e.touches[0]?.clientY},{passive:true});
conversation.addEventListener('touchmove',e=>{
  if(e.touches[0]?.clientY>touchY+4&&conversation.scrollTop>0)followLatest(false);
},{passive:true});
conversation.addEventListener('load',event=>{
  if(event.target instanceof HTMLImageElement&&!readingHistory)scrollBottom();
},true);
function nearConversationBottom(root) {
  return root.scrollHeight - root.scrollTop - root.clientHeight < 80;
}

function resumeFollowingBeforeUpdate() {
  if (readingHistory && nearConversationBottom($('#conversation')) && $('#conversation').scrollTop>historyScrollTop) followLatest(true);
}

// Growing the scroll range during a native thumb drag moves the grab point.
let pendingHistory = null, historyIdleTimer;
function finishHistoryScroll() {
  const history = pendingHistory;
  pendingHistory = null;
  if (history && history === state.turnWindow && !history.retryRequired && conversation.scrollTop < 240) {
    void loadOlderTurns(history);
  }
}
const supportsScrollEnd = 'onscrollend' in conversation;
if (supportsScrollEnd) conversation.addEventListener('scrollend', finishHistoryScroll);

conversation.addEventListener('scroll', event => {
  const root = event.currentTarget, top = root.scrollTop;
  if (historyAnchor && top !== historyAnchor.scrollTop) stopHistoryAnchor();
  if (nearConversationBottom(root)) followLatest(true);
  else if (top < historyScrollTop) followLatest(false);
  pendingHistory = top < historyScrollTop && top < 240 ? state.turnWindow : null;
  if (!supportsScrollEnd) {
    clearTimeout(historyIdleTimer);
    if (pendingHistory) historyIdleTimer = setTimeout(finishHistoryScroll, 160);
  }
  historyScrollTop = top;
}, {passive: true});

async function openThread(id,fallbackSummary=null){
  finishConversationRead();
  const navigationRequest=threadNavigationRequestGate.next();
  setMobileSidebarOpen(false);
  const listedSummary=state.threads.find(x=>x.id===id),summary=listedSummary||fallbackSummary;
  const deferred=Boolean(fallbackSummary&&!listedSummary),provisional=Boolean(!deferred&&summary);
  const root=$('#conversation');
  if(!deferred){
    resetActiveThreadSync();
    rememberActiveThread(id);
    if(provisional){prepareThread(summary);renderHeader();renderThreads()}
    else {beginComposerDraft();setActiveTurnId('')}
  }
  const generation=activeThreadSyncGeneration;
  const isCurrent=()=>generation===activeThreadSyncGeneration&&threadNavigationRequestGate.isCurrent(navigationRequest);
  beginPending(root,()=>{
    // This timer may add a hint, never erase live messages, optimistic input or approvals.
    if(!provisional||root.childElementCount){$('#threadReadHint').hidden=false;return}
    root.append(conversationNotice('Loading conversation…','pending'));
  });
  try{
    const result=await readOpeningPage(id);
    if(!isCurrent())return false;
    const latest=state.threads.find(item=>item.id===id);
    const thread=withSidebarProject({...(latest??summary),...result.thread});
    if(latest&&latest!==listedSummary){
      thread.sidebarProject=latest.sidebarProject;
      thread.projectId=latest.projectId;
    }
    resetActiveThreadSync();
    if(!provisional)prepareThread(thread);
    state.active=thread;
    rememberActiveThread(thread.id);
    renderHeader();
    renderThreads();
    paintReadHistory(thread,root);desk.enter();
    addHistoryControl(id,result.nextCursor);
    revealScene(root);
    scrollOpenedThreadToBottom();
    scheduleActiveThreadSync(0);
    void subscribeToLoadedThread(thread);
    return true;
  }catch(e){
    if(!isCurrent())return false;
    if(deferred){toast(e?.message||'Could not load side task');return false}
    if(!summary||state.active?.id!==id){if(!state.active)showEmpty();return false}
    if(root.querySelector('.turn'))toast('Could not load history. Send a message to start fresh.');
    else root.replaceChildren(conversationNotice('Could not load history. Send a message to start fresh.','error'));
    return false;
  }finally{
    if(isCurrent())finishConversationRead();
  }
}

function renderThreadPath(path=''){
  const button=$('#threadPath');
  path=path||'';
  button.hidden=!path;
  button.dataset.path=path;
  button.firstElementChild.textContent=shortPath(path);
  button.title=path;
}
function renderHeader(){const t=state.active;if(!t)return;$('#threadTitle').textContent=titleOf(t);if(t.projectless){state.projectless=true;state.workspaceContext=null;$('#projectName').textContent='Tasks';$('#projectPath').textContent='~';renderThreadPath();renderSideFiles()}else{renderThreadPath(t.cwd);setWorkspace(t.cwd||state.config.home)}syncProjectControl();refreshComposerPlaceholder();$('#threadSource').textContent=t.source||'local'}
function showEmpty(){const root=$('#conversation');if(root.querySelector('[data-notice=pending]')&&root.getAttribute('aria-busy')==='true')return;const project=state.projectless?null:(state.workspaceContext?.project||$('#projectName').textContent?.trim());root.innerHTML=`<div class="empty-state" id="emptyState"><img class="empty-brand-mark" src="/favicon.svg" alt="" data-lavendock-mark><h1>${project?`What can I help with in ${escapeHtml(project)}?`:'What can I help?'}</h1></div>`}
function ensureTurnTimeline(turnId,root=$('#conversation')){let turn=state.turns.get(turnId);if(turn?.isConnected)return turn;turn=document.createElement('article');turn.className='turn assistant-turn native-turn-timeline';turn.dataset.turnId=turnId;turn.innerHTML=`<div class="assistant-body"><div class="turn-event-stream"></div></div><div class="worked-for-divider" data-worked-for-divider hidden><span>Worked</span><button type="button" class="turn-activity-toggle" aria-expanded="false" hidden><span></span>${icons.chevron}</button><div></div></div><div class="turn-final-slot"></div>`;root.append(turn);state.turns.set(turnId,turn);state.dividers.set(turnId,turn.querySelector('[data-worked-for-divider]'));return turn}
function formatWorkedDuration(durationMs){if(!Number.isFinite(durationMs)||durationMs<1000)return null;const seconds=Math.max(1,Math.round(durationMs/1000));if(seconds<60)return`${seconds}s`;const minutes=Math.floor(seconds/60),rest=seconds%60;return rest?`${minutes}m ${rest}s`:`${minutes}m`}
function turnDurationMs(turn={}){if(Number.isFinite(turn.durationMs))return turn.durationMs;if(Number.isFinite(turn.startedAt)&&Number.isFinite(turn.completedAt))return Math.max(0,(turn.completedAt-turn.startedAt)*1000);if(Number.isFinite(turn.startedAtMs)&&Number.isFinite(turn.completedAtMs))return Math.max(0,turn.completedAtMs-turn.startedAtMs);return undefined}
function syncWorkedForDivider(turnId,durationMs){const turn=state.turns.get(turnId),divider=state.dividers.get(turnId);if(!turn||!divider)return;if(Number.isFinite(durationMs))turn.dataset.durationMs=String(durationMs);const hasActivity=Boolean(turn.querySelector('[data-agent-activity-group]')),hasFinal=Boolean(turn.querySelector('.turn-final-slot > [data-local-conversation-final-assistant]'));divider.hidden=!(hasActivity&&hasFinal)&&divider.querySelector('.turn-activity-toggle').hidden;const duration=formatWorkedDuration(Number(turn.dataset.durationMs));setActivityContent(divider.querySelector('span'),duration?'Worked for '+duration:'Worked')}
function syncCompletedActivity(turnId){
  const turn=state.turns.get(turnId);
  if(!turn?.dataset.finished)return;
  const items=state.activityItems.get(turnId);
  let count=0;
  for(const group of turn.querySelectorAll('[data-agent-activity-group]')){
    const rows=[...group.querySelectorAll('.activity-item')];
    if(group.dataset.liveOpen){delete group.dataset.liveOpen;setActivityGroupOpen(group,rows.length===1||!!savedActivityGroupExpansion(group))}
    const awaitingApproval=group.classList.contains('waiting-approval');
    let summarized=0;
    let needsAttention=awaitingApproval;
    for(const row of rows){
      const item=items?.get(row.dataset.itemId);
      const exitCode=item?.type==='commandExecution'?commandExitCode(item):null;
      const failed=row.classList.contains('error')||(exitCode!=null&&exitCode!==0);
      needsAttention||=failed;
      const success=item&&row.classList.contains('success')&&!awaitingApproval&&!failed
        &&!['reasoning','imageView'].includes(item.type)
        &&!['interrupted','cancelled','canceled'].includes(item.executionStatus);
      row.classList.toggle('turn-activity-success',Boolean(success));
      if(success)summarized++;
    }
    count+=summarized;
    group.classList.toggle('turn-activity-all-success',summarized>0&&summarized===rows.length);
    group.classList.toggle('turn-activity-mixed',summarized>0&&summarized<rows.length);
    group.classList.toggle('turn-activity-attention',needsAttention);
  }
  const divider=state.dividers.get(turnId);
  const button=divider.querySelector('.turn-activity-toggle');
  button.hidden=!count;
  divider.firstElementChild.hidden=Boolean(count);
  button.onclick=()=>{
    const expanded=turn.classList.toggle('turn-activity-expanded');
    button.setAttribute('aria-expanded',String(expanded));
  };
  if(count){
    const label=count===1?t('Completed one action'):t('Completed {count} actions',{count});
    const seconds=Math.round(Number(turn.dataset.durationMs)/1000);
    const duration=[];
    if(seconds>0){
      const format=(value,unit)=>new Intl.NumberFormat(i18n.locale,{style:'unit',unit,unitDisplay:'short'}).format(value);
      if(seconds>=60)duration.push(format(Math.floor(seconds/60),'minute'));
      if(seconds%60)duration.push(format(seconds%60,'second'));
    }
    setActivityContent(button.firstElementChild,[label,duration.join(' ')].filter(Boolean).join(' · '));
  }
  syncWorkedForDivider(turnId);
}
function finalizeTurnActivity(turn){
  const timeline=state.turns.get(turn.id);
  if(timeline&&['completed','failed','interrupted','cancelled','canceled'].includes(turn.status)){
    timeline.dataset.finished='true';
  }
  syncWorkedForDivider(turn.id,turnDurationMs(turn));
  syncCompletedActivity(turn.id);
}
function orderChildren(parent,nodes,paired=false){
  let cursor=parent.firstElementChild;
  for(const node of nodes){
    while(cursor&&!nodes.has(cursor))cursor=cursor.nextElementSibling;
    if(cursor===node)cursor=cursor.nextElementSibling;
    else if(cursor)cursor.before(...(paired?[node,node.nextElementSibling]:[node]));
  }
}
function reconcileTurnStream(turnId,stream,events){
  const blocks=new Set(),groups=new Map(),changed=new Set();
  let previous,group;
  for(const el of events){
    if(el.parentElement===stream){
      blocks.add(el);
      previous=null;
      continue;
    }
    const source=el.closest('[data-agent-activity-group]');
    if(!source||source.parentElement!==stream)continue;
    if(source!==previous){
      group=blocks.has(source)?createActivityGroup(stream,el.dataset.itemId):source;
      blocks.add(group);
      groups.set(group,new Set());
      previous=source;
    }
    if(group!==source){
      group.querySelector('.activity-items').append(el,el.nextElementSibling);
      changed.add(source);
      changed.add(group);
    }
    groups.get(group).add(el);
  }
  for(const [activity,rows] of groups)orderChildren(activity.querySelector('.activity-items'),rows,true);
  for(const activity of changed)updateActivitySummary(activity);
  orderChildren(stream,blocks);
  if(stream.lastElementChild?.matches('[data-agent-activity-group]'))state.activities.set(turnId,stream.lastElementChild);
}
function renderTurn(turn,root=$('#conversation'),preserveItems=null){
  const items=turn.items||[];
  const lastBoundary=items.findLastIndex(item=>item.type==='userMessage'||item.delivery==='async');
  const completedAnswer=turn.status==='completed'&&Number.isFinite(turn.completedAt)
    ?items.findLast(item=>item.type==='agentMessage'&&item.phase!=='commentary'&&item.delivery!=='async')
    :null;
  const events=new Set();
  for(const [index,item] of items.entries()){
    if(preserveItems?.has(item.id))continue;
    const steering=index>0||String(item.legacyId??item.id).startsWith('host-user-');
    const datedItem=item===completedAnswer&&item.completedAtMs==null&&item.startedAtMs==null
      ?{...item,completedAtMs:turn.completedAt*1000}
      :item;
    const el=upsertItem(datedItem,turn.id,root,false,steering,index<lastBoundary);
    if(el)events.add(el);
  }
  const stream=state.turns.get(turn.id)?.querySelector('.turn-event-stream');
  if(stream&&!preserveItems)reconcileTurnStream(turn.id,stream,events);
  finalizeTurnActivity(turn);
}
function textFromInput(content=[]){return content.filter(x=>x.type==='text').map(x=>x.text).join('\n')}
async function forkForMessageEdit(turnId,text){
  const source=state.active;
  if(!source||activeTurnId()||source.status?.type==='active')throw Error('Wait for the task to finish');
  let cursor=null,previous=null,found=false;
  do{
    const page=await historyPage(source.id,cursor);
    const index=page.turns.findIndex(turn=>turn.id===turnId);
    if(index>=0){
      found=true;
      if(index>0)previous=page.turns[index-1].id;
      else if(page.nextCursor)previous=(await historyPage(source.id,page.nextCursor)).turns.at(-1)?.id;
      if(page.nextCursor&&index===0&&!previous)throw Error('Could not load the previous page of chat history');
      break;
    }
    cursor=page.nextCursor;
  }while(cursor);
  if(!found)throw Error('Message not found in chat history');
  if(state.active?.id!==source.id)throw Error('The chat changed');
  const result=previous
    ?await rpc('thread/fork',{threadId:source.id,lastTurnId:previous,excludeTurns:true})
    :await rpc('thread/start',{cwd:source.cwd,model:state.selectedModel,...permissionThreadPolicy(),sessionStartSource:'startup'});
  saveComposerDraft(text,result.thread.id);
  addStartedThread(result.thread);renderThreads();
  if(state.active?.id===source.id&&await openThread(result.thread.id,result.thread))$('#prompt').focus();
  toast('Draft is ready in the new chat branch');
}
function claimOptimisticUser(item,root){if(String(item.id).startsWith('local-'))return null;const text=textFromInput(item.content),candidates=[...root.querySelectorAll('.user-turn[data-optimistic-user="true"]')];const el=candidates.find(node=>node.querySelector('.user-message')?.textContent===text);if(!el)return null;for(const[id,node]of state.items)if(node===el)state.items.delete(id);delete el.dataset.optimisticUser;state.items.set(item.id,el);return el}
function placeUserMessage(el,turnId,root,steering){
  const timeline=state.turns.get(turnId);
  const inStream=steering??Boolean(root.querySelector(`.user-turn[data-user-turn-id="${CSS.escape(turnId)}"]`)
    ||timeline?.querySelector('.turn-event-stream > *, .turn-final-slot > *'));
  el.dataset.userTurnId=turnId;
  if(inStream){
    const turn=ensureTurnTimeline(turnId,root);
    const stream=turn.querySelector('.turn-event-stream');
    if(steering===undefined)stream.append(...turn.querySelector('.turn-final-slot').children);
    stream.append(el);
  }else if(timeline?.isConnected){
    root.insertBefore(el,timeline);
  }else{
    root.append(el);
  }
}
function agentMessageIdFamily(id){const value=String(id||'');return /^item[-_]/.test(value)?'app':/^(?:msg_|host-message-)/.test(value)?'rollout':''}
function claimEquivalentAgentMessage(item,turnId){const family=agentMessageIdFamily(item.id);if(!family)return null;const text=agentMessageText(item,''),commentary=item.phase==='commentary';for(const[id,node]of state.items){if(agentMessageIdFamily(id)===family||node.closest('[data-turn-id]')?.dataset.turnId!==turnId)continue;const body=node.querySelector('.message-text'),existingCommentary=node.dataset.localConversationCommentary!==undefined;if(node.dataset.delivery===(item.delivery||'')&&existingCommentary===commentary&&body?.dataset.raw===text){state.items.set(item.id,node);return node}}return null}
function placeAgentMessage(el,item,timeline,inline){
  const commentary=item.phase==='commentary',asynchronous=item.delivery==='async';
  const stream=timeline.querySelector('.turn-event-stream'),final=timeline.querySelector('.turn-final-slot');
  if(asynchronous&&inline===undefined&&!el.parentElement)stream.append(...final.children);
  // A live update for an earlier message must keep its position across a steering boundary.
  let hasLaterBoundary=false;
  for(let next=el.nextElementSibling;next;next=next.nextElementSibling){
    if(next.matches('.user-turn, [data-delivery=async]')){hasLaterBoundary=true;break}
  }
  const slot=commentary||asynchronous||inline||hasLaterBoundary?stream:final;
  el.classList.add('assistant-response');
  el.classList.toggle('assistant-commentary',commentary);
  el.dataset.delivery=item.delivery||'';
  el.toggleAttribute('data-local-conversation-commentary',commentary);
  el.toggleAttribute('data-local-conversation-final-assistant',!commentary&&!asynchronous);
  if(el.parentElement!==slot)slot.append(el);
}
function answerDateLabel(date){
  return new Intl.DateTimeFormat(i18n.locale,{dateStyle:'medium',timeStyle:'long'}).format(date);
}
async function copyAnswerText(value){
  try{
    if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(value);
    }else{
      // The Clipboard API is unavailable on plain HTTP outside localhost.
      const previous=document.activeElement,field=document.createElement('textarea');
      field.value=value;
      field.readOnly=true;
      field.tabIndex=-1;
      field.className='answer-copy-buffer';
      document.body.append(field);
      try{
        field.select();
        if(!document.execCommand('copy'))throw Error('Clipboard unavailable');
      }finally{
        field.remove();
        previous?.focus({preventScroll:true});
      }
    }
    toast(t('Message copied'));
  }catch{
    toast(t('Could not copy message'));
  }
}
function quoteAnswer(response){
  const text=response.querySelector('.message-text').dataset.raw?.trim();
  if(!text)return;
  const time=response.querySelector('.answer-meta time');
  const label=time?.dateTime?answerDateLabel(new Date(time.dateTime)):'';
  const lines=text.split(/\r?\n/).map(line=>line?'> '+line:'>').join('\n');
  const quote=label?`> Codex · ${label}\n>\n${lines}`:lines;
  const prompt=$('#prompt'),start=prompt.selectionStart;
  const prefix=prompt.value.slice(0,start);
  const gap=prefix.trim()&&!prefix.endsWith('\n\n')?(prefix.endsWith('\n')?'\n':'\n\n'):'';
  prompt.setRangeText(gap+quote+'\n\n',start,start,'end');
  prompt.focus();
  prompt.dispatchEvent(new Event('input',{bubbles:true}));
}
function localizeAnswerMeta(footer){
  const stamp=footer.querySelector('time');
  if(stamp.dateTime){
    const date=new Date(stamp.dateTime);
    stamp.textContent=new Intl.DateTimeFormat(i18n.locale,{hour:'2-digit',minute:'2-digit'}).format(date);
    stamp.title=answerDateLabel(date);
  }
  for(const [selector,label] of [['.answer-copy','Copy'],['.answer-quote','Quote']]){
    const button=footer.querySelector(selector);
    button.title=t(label);
    button.setAttribute('aria-label',button.title);
  }
}
function syncAnswerMeta(response,item,hasText){
  let footer=response.querySelector('.answer-meta');
  if(!hasText||item.status==='inProgress'){
    if(footer)footer.hidden=true;
    return;
  }
  if(!footer){
    footer=document.createElement('footer');
    footer.className='answer-meta';
    footer.dataset.i18nIgnore='';
    footer.innerHTML=`<time class="answer-time" hidden></time>
      <button class="answer-copy" type="button">${codexIcon('copy')}</button>
      <button class="answer-quote" type="button">${codexIcon('quote')}</button>`;
    footer.querySelector('.answer-copy').onclick=()=>copyAnswerText(response.querySelector('.message-text').dataset.raw);
    footer.querySelector('.answer-quote').onclick=()=>quoteAnswer(response);
    response.append(footer);
  }
  footer.hidden=false;
  const stamp=footer.querySelector('time');
  const ms=item.completedAtMs??item.startedAtMs;
  if(Number.isFinite(ms)&&ms>0&&ms<=8640000000000000)stamp.dateTime=new Date(ms).toISOString();
  stamp.hidden=!stamp.dateTime;
  localizeAnswerMeta(footer);
}
function imageCwd(item={}){return item.cwd||state.active?.cwd||state.config.defaultCwd||'.'}
function sideTaskStatus(item,threadId){const agent=item.agentsStates?.[threadId];if(agent?.status)return agent.status;if(item.type==='subAgentActivity')return ['completed','interrupted'].includes(item.kind)?item.kind:'running';return item.status==='failed'?'errored':'running'}
function updateSideTasks(item){if(item.type==='collabAgentToolCall'){for(const threadId of item.receiverThreadIds||[]){const previous=state.sideTasks.get(threadId)||{};state.sideTasks.set(threadId,{...previous,threadId,parentThreadId:previous.parentThreadId||(item.tool==='spawnAgent'?item.senderThreadId||state.active?.id:undefined),prompt:item.prompt||previous.prompt||'',model:item.model||previous.model||'',reasoningEffort:item.reasoningEffort||previous.reasoningEffort||'',status:sideTaskStatus(item,threadId),message:item.agentsStates?.[threadId]?.message||previous.message||''})}}else if(item.type==='subAgentActivity'){const previous=state.sideTasks.get(item.agentThreadId)||{};state.sideTasks.set(item.agentThreadId,{...previous,threadId:item.agentThreadId,agentPath:item.agentPath||previous.agentPath||'',status:sideTaskStatus(item,item.agentThreadId)})}renderSideTasks()}
let summarySteps='', summaryLinks=new Set();
function updateSummary(){
  const plan=document.querySelector('#summaryPlan'),sources=document.querySelector('#summarySource');
  plan.textContent=summarySteps||'No plan in the loaded messages';
  sources.replaceChildren();
  if(!summaryLinks.size)sources.textContent='No links in the loaded messages';
  for(const href of summaryLinks){
    const link=document.createElement('a');
    link.href=href;link.target='_blank';link.rel='noopener noreferrer';link.textContent=href;
    sources.append(link);
  }
  renderSideTasks();
}
function collectSummary(item){
  if(item.type==='plan'&&item.text)summarySteps=item.text;
  const urls=item.type==='agentMessage'?item.text?.match(/https?:\/\/[^\s<>"\])]+/g)||[]:[];
  if(item.type==='webSearch'&&item.action?.url)urls.push(item.action.url);
  for(const value of urls){
    try{const u=new URL(value);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)summaryLinks.add(u.href)}catch{}
  }
  if((urls.length||item.type==='plan')&&!$('#summaryPanel').hidden)updateSummary();
}
function familyCards(){
  const family=state.agentFamily;
  const current=family?.current||{threadId:state.active?.id,parentThreadId:state.active?.parentThreadId,
    agentPath:state.active?.agentNickname||state.active?.name||t('Current chat'),status:activeTurnId()?'running':'idle'};
  const parentId=current.parentThreadId;
  const children=[...state.sideTasks.values()].filter(task=>task.threadId!==current.threadId&&task.threadId!==parentId);
  const cards=children.map(child=>({...child,role:child.parentThreadId?t('Subagent'):t('Related agent')}));
  const direct=children.filter(child=>child.parentThreadId===current.threadId);
  if(current.threadId&&(direct.length||parentId)){
    const roles=[];
    if(parentId)roles.push(t('Subagent'));
    if(direct.length)roles.push(parentId?t('Parent of {name}',{name:direct.map(c=>c.agentPath||c.threadId).join(', ')}):t('Parent agent'));
    cards.push({...current,role:roles.join(' · '),current:true});
  }
  if(parentId)cards.push({...(family?.parent||{threadId:parentId,status:'notFound'}),role:t('Parent agent')});
  return cards;
}
function renderSideTasks(){
  const list=$('#sideTaskList'),summary=$('#summarySideTasks');
  if(!list)return;
  list.replaceChildren();
  summary?.replaceChildren();
  const cards=familyCards();
  const running=task=>Number(['running','pendingInit'].includes(task.status));
  const labels={running:'Running',pendingInit:'Starting',completed:'Done',interrupted:'Interrupted',
    errored:'Error',shutdown:'Stopped',notFound:'Not found',idle:'Waiting'};
  for(const task of cards.sort((a,b)=>running(b)-running(a))){
    const button=document.createElement('button');
    button.type='button';
    button.className='side-task-card';
    button.dataset.threadId=task.threadId;
    const name=task.agentPath||task.model||task.threadId;
    const status=task.status||'idle';
    button.innerHTML=`${codexIcon('messageSquare')}
      <span class="side-task-copy">
        <strong>${escapeHtml(name)}</strong>
        <span class="agent-role">${escapeHtml(task.role)}</span>
        <small>${escapeHtml(task.message||task.prompt||task.threadId)}</small>
      </span>
      <span class="side-task-status ${escapeHtml(status)}">${escapeHtml(t(labels[status]||status))}</span>`;
    button.disabled=!!task.current||status==='notFound';
    if(task.current)button.setAttribute('aria-current','true');
    button.onclick=async()=>{
      button.disabled=true;
      button.setAttribute('aria-busy','true');
      try{
        await openThread(task.threadId,{id:task.threadId,name,preview:task.prompt||task.message||'',
          cwd:state.active?.cwd||state.config.defaultCwd,source:'local',sideTask:true});
      }finally{
        button.disabled=false;
        button.removeAttribute('aria-busy');
      }
    };
    list.append(button);
    if(summary){
      const copy=button.cloneNode(true);
      copy.onclick=()=>button.click();
      summary.append(copy);
    }
  }
  if(!cards.length){
    list.innerHTML='<div class="side-task-empty">Side tasks started by this chat will appear here.</div>';
    if(summary)summary.textContent='No side tasks';
  }
}
function upsertItem(item,turnId,root=$('#conversation'),live=true,steering,inline){
  if(item.type==='userMessage'||item.type==='agentMessage')recordMessageTime(state.active?.id,item.completedAtMs??item.startedAtMs);
  collectSummary(item);
  if(item.type==='reasoning'){
    const previous=state.activityItems.get(turnId)?.get(String(item.id));
    item={...item,
      summary:joinActivityText(item.summary).trim()?item.summary:previous?.summary,
      content:joinActivityText(item.content).trim()?item.content:previous?.content,
    };
    if(!summarizeActivity(item).active&&!activityOutput(item)){
      const group=state.turns.get(turnId)?.querySelector(`[data-item-id="${CSS.escape(String(item.id))}"]`)?.closest('[data-agent-activity-group]');
      group?.remove();
      state.activityItems.get(turnId)?.delete(String(item.id));
      syncWorkedForDivider(turnId);
      return;
    }
  }
  root.querySelector('#emptyState')?.remove();
  root.querySelector(':scope > [data-notice]')?.remove();
  let el=state.items.get(item.id),row;
  if(item.type==='userMessage'&&item.legacyId){
    const legacy=state.items.get(item.legacyId);
    if(legacy?.dataset.userTurnId===turnId){
      if(el&&el!==legacy)el.remove();
      state.items.delete(item.legacyId);
      state.items.set(item.id,legacy);
      el=legacy;
    }
  }
  if(!el&&item.type==='userMessage'){
    el=claimOptimisticUser(item,root);
    if(el)el.dataset.userTurnId=turnId;
  }
  if(!el&&item.type==='agentMessage')el=claimEquivalentAgentMessage(item,turnId);if(!el){
    if(item.type==='userMessage'){el=document.createElement('article');el.className='turn user-turn';if(String(item.id).startsWith('local-'))el.dataset.optimisticUser='true';el.innerHTML='<div class="user-message"></div>';placeUserMessage(el,turnId,root,steering)}
    else if(item.type==='agentMessage'){el=document.createElement('div');el.innerHTML='<div class="message-text"></div>'}
    else if(item.type==='imageGeneration'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.className='assistant-generated-image';timeline.querySelector('.turn-event-stream').append(el)}
    else if(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','subAgentActivity','webSearch','reasoning','plan','imageView'].includes(item.type)){const id=activityItemId(item);el=ensureActivity(turnId,root,id,item.type==='imageView'||item.type==='reasoning');row=addActivity(item,el,id)}
    else return;
    if(item.type==='userMessage'||item.type==='agentMessage'||item.type==='imageGeneration')state.items.set(item.id,el);
  }
  if(item.type==='userMessage'){
    if(steering!==undefined&&steering!==(el.parentElement!==root))placeUserMessage(el,turnId,root,steering);
    const text=textFromInput(item.content);
    const message=el.querySelector('.user-message');
    setActivityContent(message,text);
    const imageHtml=renderItemImages(item,{cwd:imageCwd(item)});
    message.hidden=!text&&Boolean(imageHtml);
    let images=el.querySelector('.user-message-images');
    if(imageHtml){
      if(!images){
        images=document.createElement('div');
        images.className='user-message-images';
        message.after(images);
      }
      setActivityContent(images,imageHtml,true);
    }else images?.remove();
    const editable=el.parentElement===root&&!el.dataset.optimisticUser&&text&&item.content?.every(entry=>entry.type==='text');
    let edit=el.querySelector('.message-edit');
    if(editable){
      if(!edit){edit=document.createElement('button');edit.type='button';edit.className='message-edit';edit.textContent='✎';edit.title=t('Edit in a new chat branch');edit.setAttribute('aria-label',edit.title);el.prepend(edit)}
      edit.onclick=async()=>{edit.disabled=true;try{await forkForMessageEdit(turnId,text)}catch(error){toast(error.message)}finally{edit.disabled=false}};
    }else edit?.remove();
  }
  if(item.type==='agentMessage'){
    const timeline=ensureTurnTimeline(turnId,root),body=el.querySelector('.message-text');
    const text=agentMessageText(item,body.dataset.raw??''),cwd=imageCwd(item);
    placeAgentMessage(el,item,timeline,inline);
    body.dataset.raw=text;
    const hasQuestions=renderAsyncQuestions(el,item,t,async (answer,card)=>{
      const sent=await submitPrompt(null,answer);
      if(sent){
        if(el.contains(document.activeElement))$('#prompt').focus();
        card.dataset.sent='';
        syncConversationQuestions(card.closest('#conversation'));
      }
    });
    body.hidden=hasQuestions;
    setActivityContent(body,hasQuestions?'':renderAssistantMarkdown(text,{cwd})+renderItemImages(item,{cwd,className:'message-image-grid structured-message-images',excludeText:text}),true);
    syncAnswerMeta(el,item,!hasQuestions&&Boolean(text.trim()));
    syncWorkedForDivider(turnId);
  }
  if(live&&(item.type==='userMessage'||item.questions))syncConversationQuestions(root);
  if(item.type==='imageGeneration'){const html=renderItemImages(item,{cwd:imageCwd(item),className:'generated-image-grid'});setActivityContent(el,html||`<div class="generated-image-pending ${item.status==='inProgress'?'loading-shimmer':''}">${item.status==='failed'?'Image generation failed':'Generating image'}</div>`,true)}
  if(item.type==='fileChange'){for(const ch of item.changes||[]){const path=ch.path||ch.filePath||'Changed file';state.changes.set(path,ch)}syncTurnReviewFromItems(turnId);renderChanges()}
  if(item.type==='collabAgentToolCall'||item.type==='subAgentActivity')updateSideTasks(item)
  if(live)scrollBottom();
  artifactMenu.track(row||el,item,imageCwd(item));
  return row||el;
}
function activityGroupExpansionKey(activity){const threadId=state.active?.id,turnId=activity.closest('[data-turn-id]')?.dataset.turnId,anchor=activity.dataset.activityGroupAnchor;return threadId&&turnId&&anchor?`codex-webui-activity-group:${threadId}:${turnId}:${anchor}`:null}
function savedActivityGroupExpansion(activity){const key=activityGroupExpansionKey(activity),saved=key&&localStorage.getItem(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityGroupOpen(activity,open,persist=false){const button=activity.querySelector('.activity-summary'),items=activity.querySelector('.activity-items');button.classList.toggle('open',open);items.classList.toggle('open',open);if(persist&&open)revealScene(items);if(persist&&!activity.classList.contains('single')){const key=activityGroupExpansionKey(activity);if(key)localStorage.setItem(key,open?'open':'closed')}}
function createActivityGroup(stream,itemId,standalone=false){
  const activity=document.createElement('div');
  activity.className='activity-group active';
  activity.dataset.agentActivityGroup='';
  activity.dataset.activityGroupAnchor=String(itemId||'activity');
  if(standalone)activity.dataset.standalone='true';
  activity.innerHTML=`<button class="activity-summary open"><span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer">Working</span>${icons.chevron}</button><div class="activity-items open"></div>`;
  activity.querySelector('.activity-summary').onclick=()=>setActivityGroupOpen(activity,!activity.querySelector('.activity-summary').classList.contains('open'),true);
  stream.append(activity);
  return activity;
}
function ensureActivity(turnId,root,itemId,standalone=false){const turn=ensureTurnTimeline(turnId,root),stream=turn.querySelector('.turn-event-stream'),existing=itemId?turn.querySelector(`[data-item-id="${CSS.escape(String(itemId))}"]`)?.closest('[data-agent-activity-group]'):null;if(existing)return existing;let activity=standalone?null:state.activities.get(turnId);if(!activity?.isConnected||activity.parentElement!==stream||stream.lastElementChild!==activity||activity.dataset.standalone==='true'){activity=createActivityGroup(stream,itemId,standalone);state.activities.set(turnId,activity)}if(!state.activityItems.has(turnId))state.activityItems.set(turnId,new Map);return activity}
function joinActivityText(value){if(typeof value==='string')return value;if(Array.isArray(value))return value.filter(part=>typeof part==='string').join('\n');return''}
function activityOutput(item){if(item.type==='reasoning')return joinActivityText(item.summary).trim()||joinActivityText(item.content).trim();const output=item.aggregatedOutput??item.output?.aggregatedOutput??item.output;if(typeof output==='string')return output;if(Array.isArray(output))return output.join('\n');return joinActivityText(item.content)||(item.result?JSON.stringify(item.result,null,2):'')}
function commandText(item){return item.command||(item.commandActions||[]).map(action=>action?.command).filter(Boolean).join('\n')||''}
function commandExitCode(item){return item.exitCode??item.output?.exitCode}
function commandFooter(item,data){if(data.active)return{label:'',icon:''};if(item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled')return{label:'Stopped',icon:''};const exitCode=commandExitCode(item);if(data.tone==='error')return{label:exitCode==null?'Failed':`Exit code ${exitCode}`,icon:''};return{label:'Success',icon:icons.check}}
const activityContent = new WeakMap();
function setActivityContent(node, value, html=false){
  const previous=activityContent.get(node);
  if(previous?.value===value&&previous.html===html)return;
  activityContent.set(node,{value,html});
  if(html)node.innerHTML=value;
  else if(node.childNodes.length===1&&node.firstChild.nodeType===Node.TEXT_NODE)node.firstChild.nodeValue=value;
  else if(node.firstChild||value)node.textContent=value;
}
function setActivityAttribute(node,name,value){
  if(value===null){if(node.hasAttribute(name))node.removeAttribute(name)}
  else if(node.getAttribute(name)!==value)node.setAttribute(name,value);
}
function setActivityOutputKind(out,kind,className=''){
  if(out.dataset.outputKind===kind)return false;
  out.dataset.outputKind=kind;
  out.className=['activity-output',className].filter(Boolean).join(' ');
  activityContent.delete(out);
  return true;
}
function renderCommandShell(out,item,data,output){
  if(setActivityOutputKind(out,'command','command-shell-wrap')){
    out.innerHTML='<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"></div></div>';
  }
  const pre=out.querySelector('.command-shell-output pre'),footer=commandFooter(item,data);
  setActivityContent(out.querySelector('.command-shell-command code'),commandText(item));
  setActivityContent(pre,output||(data.active?'':'No output'));
  pre.classList.toggle('empty',!output);
  setActivityContent(out.querySelector('.command-shell-footer'),footer.icon+'<span>'+footer.label+'</span>',true);
}
function inlineFileChangeDiff(change){const raw=unifiedDiffFromFileChanges([change]),review=parseUnifiedDiff(raw);if(!review.hasChanges){const diff=change.diff||change.unified_diff||'';return diff?`<pre>${escapeHtml(diff)}</pre>`:''}return `<div class="file-change-inline-diff">${review.files.flatMap(file=>file.hunks.map(hunk=>`<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div></div>`)).join('')}</div>`}
function renderFileChangeOutput(out,item,data,legacy){
  setActivityOutputKind(out,'file-change','file-change-output');
  const changes=item.changes||[];
  if(!changes.length){
    setActivityContent(out,'<div class="file-change-progress '+(data.active?'loading-shimmer':'')+'">'+
      escapeHtml(legacy||(data.active?'Waiting for patch details…':'No patch details'))+'</div>',true);
    return;
  }
  setActivityContent(out,changes.map(change=>{
    const path=change.path||change.filePath||'Changed file',kind=typeof change.kind==='string'?change.kind:change.kind?.type||'update';
    return '<section class="file-change-output-item"><div class="file-change-output-head">'+codexIcon('fileDiff')+
      '<span>'+escapeHtml(shortPath(path))+'</span><small>'+escapeHtml(kind)+'</small></div>'+inlineFileChangeDiff(change)+'</section>';
  }).join(''),true);
}
function isExplorationActivity(item,data=summarizeActivity(item)){return item.type==='commandExecution'&&['read','search','list'].includes(data.category)}
function renderActivityOutput(out,item,data,output){
  if(item.type==='imageView'){
    setActivityOutputKind(out,'image','activity-image-output');
    setActivityContent(out,renderItemImages(item,{cwd:imageCwd(item),className:'activity-image-grid'})||
      '<div class="message-image-unavailable" data-i18n-ui>Image unavailable</div>',true);
  }else if(item.type==='commandExecution'&&data.category==='command'){
    renderCommandShell(out,item,data,output);
  }else if(item.type==='fileChange'){
    renderFileChangeOutput(out,item,data,output);
  }else if(item.type==='reasoning'){
    setActivityOutputKind(out,'reasoning','reasoning-output message-text');
    setActivityContent(out,output?renderAssistantMarkdown(output,{cwd:imageCwd(item)}):'',true);
  }else{
    setActivityOutputKind(out,'plain');
    setActivityContent(out,isExplorationActivity(item,data)?'':output);
  }
}
function activityItemExpansionKey(row){const threadId=state.active?.id,turnId=row.closest('[data-turn-id]')?.dataset.turnId,itemId=row.dataset.itemId;return threadId&&turnId&&itemId?`codex-webui-activity-item:${threadId}:${turnId}:${itemId}`:null}
function savedActivityItemExpansion(row){const key=activityItemExpansionKey(row),saved=key&&localStorage.getItem(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityExpanded(row,expanded,persist=false){row.classList.toggle('expanded',expanded);setActivityAttribute(row,'aria-expanded',String(expanded));if(persist&&expanded)revealScene(row.nextElementSibling);if(persist){const key=activityItemExpansionKey(row);if(key)localStorage.setItem(key,expanded?'open':'closed')}}
function activityIconName(item,data=summarizeActivity(item)){if(item.type==='reasoning')return null;if(data.tone==='error')return'triangleAlert';if(item.type==='fileChange')return'fileDiff';if(data.category==='image')return'image';if(data.category==='read')return'file';if(data.category==='search'||item.type==='webSearch')return'search';if(data.category==='list')return'list';if(data.category==='command')return'terminal';return'wrench'}
function activityItemId(item){return String(item.id||item.callId||item.requestId||`${item.type}-${Date.now()}`)}
function joinActivityParts(parts){return parts.length<2?parts[0]||'Worked':`${parts.slice(0,-1).join(', ')} and ${parts.at(-1)}`}
reducedMotion.addEventListener('change',()=>{
  for(const entry of Object.values(terminalStates))if(entry.term)entry.term.options.cursorBlink=!reducedMotion.matches;
});
function completedActivitySummary(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),commands=summaries.filter(({item,data})=>item.type==='commandExecution'&&data.category==='command').length,explored=summaries.some(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error'),edits=summaries.filter(({item,data})=>item.type==='fileChange'&&data.tone!=='error').reduce((count,{item})=>count+Math.max(1,item.changes?.length||0),0),web=summaries.some(({item,data})=>item.type==='webSearch'&&data.tone!=='error'),images=summaries.some(({data})=>data.category==='image'&&data.tone!=='error'),failed=summaries.some(({data})=>data.tone==='error'),parts=[],add=(leading,following)=>parts.push(parts.length?following:leading);if(edits)add(edits===1?'Edited a file':'Edited files',edits===1?'edited a file':'edited files');if(explored)add('Read files','read files');if(commands)add(commands===1?'Ran a command':'Ran commands',commands===1?'ran a command':'ran commands');if(web)add('Searched the web','searched the web');if(images)add('Viewed images','viewed images');if(!parts.length&&failed)return'Activity failed';return joinActivityParts(parts)}
function completedActivityPrimaryItem(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),find=predicate=>summaries.find(predicate)?.item;return find(({item,data})=>item.type==='fileChange'&&data.tone!=='error')||find(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error')||find(({data})=>data.category==='command'&&data.tone!=='error')||find(({item,data})=>item.type==='webSearch'&&data.tone!=='error')||find(({data})=>data.category==='image'&&data.tone!=='error')||items.find(item=>summarizeActivity(item).tone==='error')||items[0]}
function setActivitySummaryIcon(activity,item){const holder=activity.querySelector('.activity-summary-icon'),icon=item&&activityIconName(item);if(holder){if(holder.hidden!==!icon)holder.hidden=!icon;setActivityContent(holder,icon?codexIcon(icon):'',true)}}
function commandRowSummary(item,data,expanded){if(data.active)return data.label;const interrupted=item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled',command=commandText(item);if(expanded)return interrupted?'Stopped command':'Ran command';return`${interrupted?'Stopped':'Ran'}${command?` ${command}`:' command'}`}
function updateCommandRowSummary(row,item,data,expanded=row.classList.contains('expanded')){const summary=row.querySelector('.activity-name');if(summary)setActivityContent(summary,commandRowSummary(item,data,expanded))}
function updateActivitySummary(activity){
  const turn=activity.closest('[data-turn-id]'),turnId=turn?.dataset.turnId,summary=activity.querySelector('.activity-summary-copy');
  if(!turn||!summary)return;
  const allItems=state.activityItems.get(turnId);
  const items=Array.from(activity.querySelectorAll('.activity-item'),row=>allItems?.get(row.dataset.itemId)).filter(Boolean);
  activity.classList.toggle('single',items.length===1);
  const activeItem=items.findLast(item=>summarizeActivity(item).active);
  const waiting=activity.classList.contains('waiting-approval')&&
    [...state.requestCards.values()].some(request=>request.group===activity);
  setActivitySummaryIcon(activity,activeItem||completedActivityPrimaryItem(items));
  setActivityContent(summary,waiting?'Waiting for approval':activeItem?summarizeActivity(activeItem).label:completedActivitySummary(items));
  summary.classList.toggle('loading-shimmer',Boolean(activeItem)&&!waiting);
  activity.classList.toggle('active',Boolean(activeItem));
  if(activeItem)activity.dataset.liveOpen='true';
  setActivityGroupOpen(activity,items.length===1||(savedActivityGroupExpansion(activity)??(!turn.dataset.finished&&(Boolean(activeItem)||activity.dataset.liveOpen==='true'))));
  syncWorkedForDivider(turnId);
}
function addActivity(item,activity,id=activityItemId(item)){
  const data=summarizeActivity(item),turnId=activity.closest('[data-turn-id]').dataset.turnId;
  const items=state.activityItems.get(turnId)||new Map,box=activity.querySelector('.activity-items');
  items.set(id,item);
  state.activityItems.set(turnId,items);
  let row=box.querySelector('[data-item-id="'+CSS.escape(id)+'"]');
  if(!row){
    row=document.createElement('div');
    row.className='activity-item';
    row.dataset.itemId=id;
    const out=document.createElement('div');
    out.className='activity-output';
    box.append(row,out);
  }

  const imageView=item.type==='imageView',reasoning=item.type==='reasoning',fileChange=item.type==='fileChange';
  const command=item.type==='commandExecution'&&data.category==='command';
  const layout=command?'command':reasoning?'reasoning':fileChange?'file-change':'tool';
  if(row.dataset.activityLayout!==layout){
    row.dataset.activityLayout=layout;
    const chevron='<span class="activity-'+layout+'-chevron">'+icons.chevron+'</span>';
    const copy='<div class="activity-copy"><div class="activity-name">';
    if(command)row.innerHTML='<span class="activity-command-icon">'+icons.terminal+'</span>'+copy+'</div></div>'+chevron;
    else if(reasoning)row.innerHTML=copy+'</div></div>'+chevron;
    else row.innerHTML='<span class="activity-motion"></span>'+copy+
      '<span class="activity-label"></span> <span class="activity-detail" hidden></span></div></div>'+
      '<span class="activity-result">'+(fileChange?icons.chevron:'')+'</span>';
  }

  const previousActive=row.classList.contains('active'),savedExpanded=savedActivityItemExpansion(row);
  const output=activityOutput(item),reasoningLive=reasoning&&data.active&&Boolean(output);
  const expandable=imageView||command||fileChange||(reasoning?!data.active&&Boolean(output):!isExplorationActivity(item,data)&&Boolean(output));
  const existingExpanded=row.hasAttribute('aria-expanded')?row.classList.contains('expanded'):imageView;
  const expanded=reasoningLive||(expandable&&(reasoning&&previousActive?false:savedExpanded??existingExpanded));
  const classes=['activity-item',command&&'command-activity',reasoning&&'reasoning-activity',imageView&&'image-activity',
    fileChange&&'file-change-activity',data.active?'active':'settled',data.tone,expanded&&'expanded'].filter(Boolean).join(' ');
  const summarized=row.classList.contains('turn-activity-success')?' turn-activity-success':'';
  if(row.className!==classes+summarized)row.className=classes+summarized;
  setActivityAttribute(row,'role',expandable?'button':null);
  setActivityAttribute(row,'tabindex',expandable?'0':'-1');
  setActivityAttribute(row,'aria-expanded',expandable?String(expanded):null);

  const name=row.querySelector('.activity-name'),detail=name.querySelector('.activity-detail');
  const awaitingApproval=activity.classList.contains('waiting-approval')&&
    [...state.requestCards.values()].some(request=>request.group===activity&&String(request.itemId)===id);
  name.classList.toggle('loading-shimmer',data.active&&!awaitingApproval);
  if(command)updateCommandRowSummary(row,item,data,expanded);
  else if(reasoning)setActivityContent(name,data.label);
  else{
    setActivityContent(name.querySelector('.activity-label'),data.label);
    const detailText=shortPath(data.detail||'');
    if(detail.hidden!==!detailText)detail.hidden=!detailText;
    setActivityContent(detail,detailText);
    const holder=row.querySelector('.activity-motion');
    const icon=activityIconName(item,data);
    setActivityContent(holder,icon?codexIcon(icon):'',true);
  }

  renderActivityOutput(row.nextElementSibling,item,data,output);
  row.onclick=expandable?()=>{
    const next=!row.classList.contains('expanded');
    setActivityExpanded(row,next,true);
    if(command)updateCommandRowSummary(row,item,data,next);
  }:null;
  row.onkeydown=expandable?event=>{
    if(event.key==='Enter'||event.key===' '){event.preventDefault();row.click()}
  }:null;
  updateActivitySummary(activity);
  return row;
}
function diffForTurn(turnId){return state.turnDiffs.get(turnId)||null}
function recordTurnReview(turnId,raw,source='fileChange'){if(!turnId||!raw)return null;const existing=state.turnDiffs.get(turnId);if(source!=='native'&&existing?.source==='native')return existing;const review=parseUnifiedDiff(raw);if(!review.hasChanges)return null;review.turnId=turnId;review.raw=raw;review.source=source;state.turnDiffs.set(turnId,review);state.activeReview=review;$('#reviewTab').hidden=false;renderChanges();return review}
function syncTurnReviewFromItems(turnId){const items=state.activityItems.get(turnId),changes=items?[...items.values()].flatMap(item=>item?.type==='fileChange'&&Array.isArray(item.changes)?item.changes:[]):[],raw=unifiedDiffFromFileChanges(changes);if(raw)recordTurnReview(turnId,raw)}
function saveReviewPreferences(){localStorage.setItem('codex-webui-review-preferences',JSON.stringify(reviewPreferences))}
function reviewLineHtml(line){if(!line)return '<div class="review-line empty"><span class="review-sign"></span><code></code></div>';return `<div class="review-line ${line.type}"><span class="review-sign">${line.type==='add'?'+':line.type==='delete'?'−':' '}</span><code>${escapeHtml(line.text)}</code></div>`}
function reviewHunkHtml(hunk){if(reviewPreferences.mode==='split'){return `<div class="review-split-lines">${splitDiffHunk(hunk).map(row=>`<div class="review-split-row"><div class="review-side old">${reviewLineHtml(row.left)}</div><div class="review-side new">${reviewLineHtml(row.right)}</div></div>`).join('')}</div>`}return `<div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div>`}
function syncReviewControls(review){const has=!!review?.hasChanges;$('#reviewMode').disabled=!has;$('#reviewWrap').disabled=!has;$('#reviewExpand').disabled=!has;$('#reviewPatch').disabled=!has||!state.active?.id||!review?.turnId;$('#reviewMode').title=reviewPreferences.mode==='unified'?'Switch to split diff':'Switch to unified diff';$('#reviewWrap').title=reviewPreferences.wrap?'Disable word wrap':'Enable word wrap';$('#reviewExpand').title=reviewPreferences.expanded?'Collapse all diffs':'Expand all diffs';$('#reviewPatch').title=reviewPatchState==='undo'?'Undo changes':'Reapply changes';$('#reviewPatch').innerHTML=codexIcon(reviewPatchState==='undo'?'undo':'redo')}
function renderChanges(){const list=$('#changeList'),review=state.activeReview||[...state.turnDiffs.values()].at(-1)||null,reviewVisible=document.body.classList.contains('side-panel-open')&&!$('#reviewPanelContent').hidden;document.body.classList.toggle('review-split-open',reviewVisible&&reviewPreferences.mode==='split'&&!!review?.hasChanges&&innerWidth>1200);list.dataset.mode=reviewPreferences.mode;list.classList.toggle('wrap',reviewPreferences.wrap);if(review?.hasChanges){$('#changeCount').textContent=review.fileCount;$('#changeSummary').textContent=`${review.fileCount} changed file${review.fileCount===1?'':'s'}`;$('#reviewStats').innerHTML=`<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;list.innerHTML='';for(const file of review.files){const section=document.createElement('section');section.className='review-file';section.dataset.path=file.path;section.innerHTML=`<button class="review-file-head" aria-expanded="${reviewPreferences.expanded}">${codexIcon('chevronDown','review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span></button><div class="review-hunks"${reviewPreferences.expanded?'':' hidden'}></div>`;const body=section.querySelector('.review-hunks');for(const hunk of file.hunks){const h=document.createElement('div');h.className='review-hunk';h.innerHTML=`<div class="review-hunk-head">${escapeHtml(hunk.header)}</div>${reviewHunkHtml(hunk)}`;body.append(h)}section.querySelector('.review-file-head').onclick=e=>{const open=e.currentTarget.getAttribute('aria-expanded')==='true';e.currentTarget.setAttribute('aria-expanded',String(!open));body.hidden=open};if(activeWorkspaceRoot()&&file.path!=='/dev/null'){const open=document.createElement('button');open.type='button';open.className='pill review-open-file';open.textContent=t('Open file');open.onclick=()=>openWorkspaceFile(activeWorkspaceRoot(),file.path);section.insertBefore(open,body)}list.append(section)}syncReviewControls(review);return}$('#reviewStats').textContent='';$('#changeCount').textContent=state.changes.size;$('#changeSummary').textContent=state.changes.size?`${state.changes.size} changed file${state.changes.size===1?'':'s'}`:'No changes yet';list.innerHTML='';for(const [path,ch] of state.changes){const el=document.createElement('div');el.className='change-item';el.innerHTML=`<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions||0}</span> <span class="minus">−${ch.deletions||0}</span></div>`;list.append(el)}if(!state.changes.size)list.innerHTML='<div class="panel-empty">Changes made by Codex will appear here.</div>';syncReviewControls(null)}
async function applyActiveReviewPatch(){const review=state.activeReview;if(!review?.turnId||!state.active?.id)return;const action=reviewPatchState,button=$('#reviewPatch');button.disabled=true;button.innerHTML=codexIcon('loaderCircle','review-loading');try{const response=await fetch('/api/review/patch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({threadId:state.active.id,turnId:review.turnId,action})}),result=await response.json();if(!response.ok)throw new Error(result.error||'Review patch failed');reviewPatchState=action==='undo'?'reapply':'undo';toast(action==='undo'?'Changes reverted':'Changes reapplied')}catch(error){toast(error.message)}finally{syncReviewControls(review)}}
function applyTerminalInteraction(p){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId);if(current?.type!=='commandExecution')return;let buffer=current.terminalInputBuffer||'',commands=[];for(const char of String(p.stdin||'')){if(char==='\r'||char==='\n'){const command=buffer.trim();if(command)commands.push(command);buffer='';continue}if(char==='\u0003'){buffer='';continue}if(char==='\b'||char==='\u007f'){buffer=buffer.slice(0,-1);continue}buffer+=char}const actions=[...(current.commandActions||[]),...commands.map(command=>({type:'unknown',command}))];upsertItem({...current,status:'inProgress',terminalInputBuffer:buffer,commandActions:actions},p.turnId)}

function onNotification(method,p){
  if(method==='desktop/agents'){agentPanel.changed();return}
  if(method==='desktop/queue'&&p.threadId){desk.queue(p.threadId,p.items);return}
  if(method==='desktop/preferences'){desk.applyPreferences(p);return}
  if((method==='thread/status/changed'&&state.sideTasks.has(p.threadId))||method==='turn/completed'||(method==='thread/started'&&p.thread?.parentThreadId===state.active?.id))desk.refresh();
  if(method==='thread/status/changed'||method==='turn/started'||method==='turn/completed')updateSidebarThreadActivity(method,p);
  if(method==='item/completed'&&p.threadId&&['userMessage','agentMessage'].includes(p.item?.type)){
    const ms=p.item.completedAtMs??p.item.startedAtMs;
    if(ms)recordMessageTime(p.threadId,ms);
    else{
      clearTimeout(timeRefresh);
      timeRefresh=setTimeout(refreshMessageTimes,300);
    }
  }
  if (p.threadId && p.threadId !== state.active?.id) {
    if (method === 'turn/completed') {
      maybeNotifyTaskCompleted(p);
      refreshThreadsSoon();
      return;
    }
    if (method.startsWith('item/') || method.startsWith('turn/') || method === 'serverRequest/resolved') return;
  }
  if(method==='thread/goal/updated'||method==='thread/goal/cleared'){
    if(goalView?.threadId===p.threadId) updateGoalView(goalView,p.goal??null);
    return;
  }
  resumeFollowingBeforeUpdate();
  if(method==='turn/plan/updated'&&p.threadId===state.active?.id){
    summarySteps=(p.plan||[]).map(x=>({completed:'✓',inProgress:'→',pending:'○'}[x.status]||'·')+' '+x.step).join('\n');
    updateSummary();return;
  }
  if(method==='serverRequest/resolved'){
    removeApprovalCard(p.requestId);
    return;
  }
  if(method==='account/updated')loadAccount(true);
  else if(method==='account/rateLimits/updated'&&(!p.rateLimits?.limitId||p.rateLimits.limitId==='codex'))scheduleAccountUsageRefresh();
  else if(method==='thread/started'){addStartedThread(p.thread);renderThreads()}
  else if(method==='thread/name/updated'){const t=state.threads.find(x=>x.id===p.threadId);if(t)t.name=p.name;if(state.active?.id===p.threadId)state.active.name=p.name;renderThreads();renderHeader()}
  else if(method==='turn/started'){if(!p.threadId||p.threadId===state.active?.id)setActiveTurnId(p.turn?.id||'');scrollBottom();scheduleActiveThreadSync(0)}
  else if(method==='item/started')upsertItem({...p.item,status:'inProgress'},p.turnId);
  else if(method==='item/completed'){
    const status=['failed','declined','errored','interrupted','cancelled','canceled'].includes(p.item?.status)?p.item.status:'completed';
    const item={...p.item,status};
    if(item.type==='agentMessage'&&status==='completed'&&item.completedAtMs==null&&item.startedAtMs==null)item.completedAtMs=Date.now();
    upsertItem(item,p.turnId);
    syncCompletedActivity(p.turnId);
  }
  else if(method==='item/agentMessage/delta'){let el=state.items.get(p.itemId);if(!el){upsertItem({id:p.itemId,type:'agentMessage',text:''},p.turnId);el=state.items.get(p.itemId)}const body=el.querySelector('.message-text');body.dataset.raw=(body.dataset.raw||'')+p.delta;setActivityContent(body,renderAssistantMarkdown(body.dataset.raw,{cwd:imageCwd()}),true);scrollBottom()}
  else if(method==='item/reasoning/summaryPartAdded')upsertReasoningDelta(p,null);
  else if(method==='item/reasoning/summaryTextDelta')upsertReasoningDelta(p,'summary');
  else if(method==='item/reasoning/textDelta')upsertReasoningDelta(p,'content');
  else if(method==='item/commandExecution/outputDelta'){
    const turn=state.turns.get(p.turnId),id=String(p.itemId),item=state.activityItems.get(p.turnId)?.get(id);
    if(item)item.aggregatedOutput=activityOutput(item)+(p.delta||'');
    const row=turn?.querySelector('[data-item-id="'+CSS.escape(id)+'"]');
    if(row){
      const target=row.nextElementSibling.querySelector('.command-shell-output pre')||row.nextElementSibling;
      setActivityContent(target,item?activityOutput(item):(target.classList.contains('empty')?'':target.textContent||'')+(p.delta||''));
      target.classList.remove('empty');
    }
  }
  else if(method==='item/commandExecution/terminalInteraction')applyTerminalInteraction(p)
  else if(method==='item/fileChange/outputDelta'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress'}:{id:itemId,type:'fileChange',status:'inProgress',changes:[]};item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');upsertItem(item,p.turnId)}
  else if(method==='item/fileChange/patchUpdated'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress',changes:p.changes||[]}:{id:itemId,type:'fileChange',status:'inProgress',changes:p.changes||[]};upsertItem(item,p.turnId)}
  else if(method==='turn/diff/updated'){if(p.threadId&&state.active?.id&&p.threadId!==state.active.id)return;recordTurnReview(p.turnId,p.diff||'','native')}
  else if(method==='turn/completed'){if((!p.threadId||p.threadId===state.active?.id)&&(!p.turn?.id||activeTurnId()===p.turn.id))setActiveTurnId('');if(p.turn?.id){renderTurn(p.turn);syncConversationQuestions($('#conversation'));scrollBottom();}maybeNotifyTaskCompleted(p);scheduleActiveThreadSync(0);refreshThreadsSoon()}
  else if(method==='thread/tokenUsage/updated'){const threadId=p.threadId||state.active?.id;if(threadId&&p.tokenUsage)state.tokenUsage.set(threadId,p.tokenUsage);if(threadId===state.active?.id)renderContextUsage()}
  else if(method==='thread/status/changed'){
    if(p.threadId===state.active?.id){
      const wasUnloaded=state.active.status?.type==='notLoaded';
      state.active.status=p.status;
      if(wasUnloaded)void subscribeToLoadedThread(state.active);
      scheduleActiveThreadSync(0);
    }
    refreshThreadsSoon();
  }
  else if(method==='error')toast(p.error?.message||p.message||'Codex error');
}
function upsertReasoningDelta(p,field){const itemId=String(p.itemId),items=state.activityItems.get(p.turnId),current=items?.get(itemId),item=current?.type==='reasoning'?{...current,status:'inProgress'}:{id:itemId,type:'reasoning',status:'inProgress',summary:[],content:[]};if(field){const index=field==='summary'?(p.summaryIndex??0):(p.contentIndex??0),parts=Array.isArray(item[field])?[...item[field]]:[];while(parts.length<=index)parts.push('');parts[index]=(parts[index]||'')+(p.delta||'');item[field]=parts}upsertItem(item,p.turnId);scrollBottom()}
function setApprovalWaiting(group,itemId,waiting){
  if(!group)return;
  const row=itemId?group.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`):null;
  const summary=group.querySelector('.activity-summary-copy');
  group.classList.toggle('waiting-approval',waiting);
  row?.querySelector('.activity-name')?.classList.toggle('loading-shimmer',!waiting&&row.classList.contains('active'));
  if(waiting){
    setActivityContent(summary,'Waiting for approval');
    summary.classList.remove('loading-shimmer');
  }else updateActivitySummary(group);
}
function approvalIcon(kind){return kind==='network'?codexIcon('globe'):kind==='patch'?codexIcon('fileDiff'):kind==='permission'?codexIcon('shield'):codexIcon('terminal')}
function approvalBody(model,p){if(model.kind==='exec'||model.kind==='network')return `<div class="approval-command"><code>${escapeHtml(p.command||model.title)}</code></div>`;if(model.kind==='patch'){const review=diffForTurn(p.turnId);return review?.hasChanges?`<button type="button" class="approval-review-link">${codexIcon('fileDiff')}<span>Review ${review.fileCount} changed file${review.fileCount===1?'':'s'}</span><span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span></button>`:''}return permissionRows(p.permissions).map(row=>`<div class="permission-row"><span>${escapeHtml(row.label)}</span><code>${escapeHtml(shortPath(row.value))}</code></div>`).join('')}
function removeApprovalCard(id){
  const entry=state.requestCards.get(id);
  if(!entry)return;
  state.requestCards.delete(id);
  entry.card.remove();
  setApprovalWaiting(entry.group,entry.itemId,false);
  for(const other of state.requestCards.values()){
    if(other.group===entry.group)setApprovalWaiting(other.group,other.itemId,true);
  }
}
function renderPendingApprovals(){
  for(const request of pendingApprovals.values()){
    if(request.params?.threadId===state.active?.id)onServerRequest(request);
  }
}
function syncPendingApprovals(requests){
  const next=new Map(requests.map(request=>[request.id,request]));
  for(const [id,request] of pendingApprovals){
    if(next.get(id)?.approvalToken!==request.approvalToken)removeApprovalCard(id);
  }
  pendingApprovals.clear();
  for(const [id,request] of next)pendingApprovals.set(id,request);
  renderPendingApprovals();
  agentPanel.changed();
}
async function openAgentApproval(approval){
  if(state.active?.id!==approval.threadId&&!await openThread(approval.threadId))return null;
  const request=pendingApprovals.get(approval.id);
  if(request?.approvalToken!==approval.token){
    toast(t('Approval request is no longer available'));
    return null;
  }
  renderPendingApprovals();
  return state.requestCards.get(approval.id)?.card;
}
function onServerRequest(req){
  const p=req.params||{};
  if(p.threadId && p.threadId!==state.active?.id)return;
  if(state.requestCards.get(req.id)?.card.isConnected)return;
  if(!isApprovalRequest(req.method))return;
  resumeFollowingBeforeUpdate();
  const group=ensureActivity(p.turnId||'approval',$('#conversation'),p.itemId),model=buildApprovalModel(req),card=document.createElement('section');card.className='approval-card';card.dataset.codexApprovalSurface='';card.innerHTML=`<div class="approval-content"><div class="approval-identity">${approvalIcon(model.kind)}<span>${escapeHtml(model.identity)}</span></div><div class="approval-title">${escapeHtml(model.title)}</div>${model.subtitle?`<div class="approval-subtitle">${escapeHtml(shortPath(model.subtitle))}</div>`:''}${model.reason?`<div class="approval-reason"><span>Reason</span><p>${escapeHtml(model.reason)}</p></div>`:''}</div><div class="approval-body">${approvalBody(model,p)}</div><form class="approval-actions">${model.leading?`<button type="button" class="approval-leading">${escapeHtml(model.leading.label)}</button>`:''}<div class="approval-actions-main"><button type="button" class="approval-deny">${escapeHtml(model.deny.label)}</button>${model.scoped?`<div class="approval-split"><button type="submit" class="approval-primary" autofocus>${escapeHtml(model.primary.label)}</button><button type="button" class="approval-menu-toggle" aria-label="Approval options" aria-expanded="false">${codexIcon('chevronDown')}</button><div class="approval-menu" hidden><button type="button" class="approval-scoped">${escapeHtml(model.scoped.label)}</button></div></div>`:`<button type="submit" class="approval-primary" autofocus>${escapeHtml(model.primary.label)}</button>`}</div></form>`;group.after(card);state.requestCards.set(req.id,{card,group,itemId:p.itemId});setApprovalWaiting(group,p.itemId,true);
  const answer=async decision=>{
    const buttons=card.querySelectorAll('button');
    if(card.matches('[aria-busy="true"]'))return;
    card.setAttribute('aria-busy','true');
    for(const button of buttons)button.disabled=true;
    try{
      await respondToCodex(req,model.kind==='permission'?decision:{decision});
      if(!req.approvalToken)removeApprovalCard(req.id);
    }catch(error){
      if(card.isConnected){
        card.removeAttribute('aria-busy');
        for(const button of buttons)button.disabled=false;
      }
      if(!error?.silentTransportSwitch)toast(t(error.message));
    }
  };card.querySelector('form').onsubmit=e=>{e.preventDefault();answer(model.primary.decision)};card.querySelector('.approval-deny').onclick=()=>answer(model.deny.decision);card.querySelector('.approval-scoped')?.addEventListener('click',()=>answer(model.scoped.decision));card.querySelector('.approval-leading')?.addEventListener('click',()=>answer(model.leading.decision));card.querySelector('.approval-review-link')?.addEventListener('click',()=>openReviewPanel(diffForTurn(p.turnId)));const menuToggle=card.querySelector('.approval-menu-toggle'),menu=card.querySelector('.approval-menu');menuToggle?.addEventListener('click',()=>{const open=menu.hidden;menu.hidden=!open;menuToggle.setAttribute('aria-expanded',String(open))});scrollBottom()}
const slashCommandCatalog=[
  {id:'model',title:'Model',description:'Choose model and reasoning effort',icon:'wrench'},
  {id:'plan',title:'Plan mode',description:'Turn plan mode on',icon:'list'},
  {id:'project',title:'Project',description:'Choose project for new tasks',icon:'folderOpen'},
  {id:'reasoning',title:'Reasoning',description:'Choose reasoning effort',icon:'wrench'},
  {id:'init',title:'Init',description:'Create an AGENTS.md file with instructions for Codex',icon:'file'},
  {id:'dot',title:'Dot',description:'Open primary Dot',icon:'list'},
  {id:'dots',title:'Dots',description:'Browse Dots',icon:'list'},
  {id:'goal',title:'Goal',description:'Set a goal for Codex or manage the current one',icon:'check'},
  {id:'mcp',title:'MCP',description:'Show MCP server status',icon:'wrench'},
  {id:'compact',title:'Compact',description:"Compact this task's context",icon:'list',requiresThread:true},
  {id:'status',title:'Status',description:'Show task id, context usage, and rate limits',icon:'info',requiresThread:true},
];
function closeComposerAutocomplete(){const menu=$('#composerAutocomplete');autocompleteState.requestId++;menu.hidden=true;menu.replaceChildren();delete menu.dataset.type;autocompleteState.match=null;autocompleteState.items=[];autocompleteState.selected=0;autocompleteState.message=''}
function renderComposerAutocomplete(){const menu=$('#composerAutocomplete'),items=autocompleteState.items;menu.innerHTML='';menu.dataset.type=autocompleteState.match?.type||'';menu.setAttribute('aria-label',autocompleteState.match?.type==='slash'?'Slash command menu':'Mention menu');if(!items.length){const empty=document.createElement('div');empty.className='autocomplete-empty';empty.textContent=autocompleteState.message||(autocompleteState.match?.type==='mention'?'Type to search for files':'No commands');menu.append(empty)}else for(const[index,item]of items.entries()){const button=document.createElement('button');button.type='button';button.className='autocomplete-item'+(index===autocompleteState.selected?' selected':'');button.dataset.autocompleteId=item.id;button.role='option';button.setAttribute('aria-selected',String(index===autocompleteState.selected));button.innerHTML=`${codexIcon(item.icon||'file')}<span class="autocomplete-copy"><strong class="autocomplete-title">${escapeHtml(item.title)}</strong><small class="autocomplete-description">${escapeHtml(item.description)}</small></span>`;button.onpointerdown=event=>event.preventDefault();button.onclick=()=>selectComposerAutocomplete(index);menu.append(button)}menu.hidden=false}
function currentComposerCwd(){if(state.projectless&&!state.active)return'';const path=state.active?.cwd||$('#projectPath').textContent||state.config.defaultCwd;return path.startsWith('~')?state.config.home+path.slice(1):path}
async function searchMentionSuggestions(match){const query=match.query.trim(),requestId=++autocompleteState.requestId;if(!query){autocompleteState.items=[];autocompleteState.message=state.projectless&&!state.active?'Choose a project to mention files':'Type to search for files';renderComposerAutocomplete();return}const tasks=state.threads.filter(thread=>titleOf(thread).toLowerCase().includes(query.toLowerCase())).slice(0,5).map(thread=>({id:`task:${thread.id}`,source:'task',threadId:thread.id,title:titleOf(thread),description:`Task · ${shortPath(thread.cwd)}`,icon:'messageSquare'})),cwd=currentComposerCwd();if(!cwd){autocompleteState.items=[{id:'choose-project',source:'action',title:'Choose project',description:'Select a project to mention files',icon:'folderOpen'},...tasks];autocompleteState.selected=0;autocompleteState.message='';renderComposerAutocomplete();return}autocompleteState.items=[];autocompleteState.message='Searching files…';renderComposerAutocomplete();try{const response=await fetch(`/api/files/search?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}`,{cache:'no-store'}),data=await response.json();if(!response.ok)throw new Error(data.error||'File search unavailable');if(requestId!==autocompleteState.requestId||autocompleteState.match?.type!=='mention'||autocompleteState.match.query!==match.query)return;const files=(data.items||[]).map(item=>{const parts=item.path.split('/');return{id:`${item.kind}:${item.path}`,source:item.kind,path:item.path,title:parts.at(-1),description:parts.length>1?parts.slice(0,-1).join('/'):(item.kind==='folder'?'Folder':'File'),icon:item.kind==='folder'?'folderOpen':'file'}});autocompleteState.items=[...files,...tasks];autocompleteState.selected=0;autocompleteState.message=autocompleteState.items.length?'':'No files or tasks found';renderComposerAutocomplete()}catch(error){if(requestId!==autocompleteState.requestId)return;autocompleteState.items=tasks;autocompleteState.message=tasks.length?'':error.message;renderComposerAutocomplete()}}
function updateComposerAutocomplete(){const input=$('#prompt'),match=getComposerAutocomplete(input.value,input.selectionStart??input.value.length);if(!match){closeComposerAutocomplete();return}autocompleteState.match=match;autocompleteState.selected=0;if(match.type==='slash'){autocompleteState.requestId++;const query=match.query.trim().toLowerCase();autocompleteState.items=slashCommandCatalog.filter(item=>(!item.requiresThread||state.active)&&(item.id.includes(query)||item.title.toLowerCase().includes(query)));autocompleteState.message='';renderComposerAutocomplete();return}searchMentionSuggestions(match)}
function moveComposerAutocomplete(delta){if(!autocompleteState.items.length)return;autocompleteState.selected=(autocompleteState.selected+delta+autocompleteState.items.length)%autocompleteState.items.length;renderComposerAutocomplete()}
function setPlanMode(active){state.planMode=Boolean(active);refreshComposerPlaceholder();syncPermissionControl()}
function applyAutocompleteToken(match,replacement){const input=$('#prompt'),result=applyComposerSuggestion(input.value,match,replacement);input.value=result.text;input.setSelectionRange(result.cursor,result.cursor);resizePrompt()}
function renderContextTray(){
  const tray=$('#composerContextTray');
  tray.replaceChildren();
  const images=state.composerImages.map(path=>({
    id:path,title:path.split(/[\\/]/).at(-1),icon:'image',uploadedImage:true,
  }));
  for(const entry of [...state.composerMentions,...images]){
    const chip=document.createElement('div');
    chip.className='composer-context-chip';
    chip.dataset.contextId=entry.id;
    chip.innerHTML=`${codexIcon(entry.icon||'file')}<span>${escapeHtml(entry.title)}</span><button type="button" aria-label="Remove ${escapeHtml(entry.title)}">${codexIcon('x')}</button>`;
    chip.querySelector('button').onclick=()=>{
      if(entry.uploadedImage){
        state.composerImages=state.composerImages.filter(path=>path!==entry.id);
        saveComposerImages();
        syncComposerSubmitState();
      }else state.composerMentions=state.composerMentions.filter(item=>item.id!==entry.id);
      renderContextTray();
    };
    tray.append(chip);
  }
  tray.hidden=!tray.childElementCount;
}
function selectComposerAutocomplete(index=autocompleteState.selected){const item=autocompleteState.items[index],match=autocompleteState.match;if(!item||!match)return;const id=item.id;if(item.source==='action'&&id==='choose-project'){closeComposerAutocomplete();openFolderPicker()}else if(item.source==='file'||item.source==='folder'){applyAutocompleteToken(match,`@${item.path}`);if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item});renderContextTray();closeComposerAutocomplete()}else if(item.source==='task'){applyAutocompleteToken(match,`@${item.title}`);if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item});renderContextTray();closeComposerAutocomplete()}else{if(id==='init')applyAutocompleteToken(match,'/init');closeComposerAutocomplete();if(id==='plan'){setPlanMode(!state.planMode);$('#prompt').value='';resizePrompt()}else if(id==='model'){ $('#prompt').value='';resizePrompt();openModelMenu()}else if(id==='reasoning'){ $('#prompt').value='';resizePrompt();openModelMenu()}else if(id==='project'){ $('#prompt').value='';resizePrompt();openFolderPicker()}else if(id==='mcp'){ $('#prompt').value='';resizePrompt();openSettings('connections')}else if(id==='dot'||id==='dots'){openDotsCommand(id)}else if(id==='goal'){openGoalCommand($('#prompt').value)}else if(id==='compact'){void compactActiveContext()}else if(id==='status'){ $('#prompt').value='';resizePrompt();toast(state.active?.id?`Task ${state.active.id}`:'No active task')}}requestAnimationFrame(()=>$('#prompt').focus())}
async function compactActiveContext(){
  const thread=state.active,original=$('#prompt').value;
  if(!thread||activeTurnId()||thread.status?.type==='active')return toast('Wait for the task to finish');
  try{
    if(thread.status?.type==='notLoaded')await rpc('thread/resume',{threadId:thread.id,excludeTurns:true});
    await rpc('thread/compact/start',{threadId:thread.id});
    if(state.active?.id===thread.id&&$('#prompt').value===original){$('#prompt').value='';resizePrompt()}
    toast('Context compaction started');
  }catch(error){toast(error.message)}
}
function handlePromptInput(){resizePrompt();updateComposerAutocomplete()}
function handlePromptKeydown(event) {
  // Some browsers report an IME key as 229 at the composition boundary.
  if (event.isComposing || event.keyCode === 229) return;
  if (!$('#composerAutocomplete').hidden && !(event.key==='Enter'&&(event.ctrlKey||event.metaKey))) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveComposerAutocomplete(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      selectComposerAutocomplete();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeComposerAutocomplete();
      return;
    }
  }
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault();
    const prompt = event.currentTarget;
    prompt.setRangeText('\n', prompt.selectionStart, prompt.selectionEnd, 'end');
    handlePromptInput();
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    $('#composer').requestSubmit($('#sendButton'));
  }
}
async function resumeActiveThread() {
  if (!state.active) return null;
  const threadId = state.active.id, generation = activeThreadSyncGeneration;
  const resumed = await rpc('thread/resume', {threadId, excludeTurns: true});
  if (generation !== activeThreadSyncGeneration || threadId !== state.active?.id) return null;
  state.active = {...state.active, ...resumed.thread, turns: state.active.turns};
  renderHeader();
  return resumed;
}
const attachmentButton = document.querySelector('[data-composer-control="add"]');
const attachmentInput = $('#composerFileInput');
let attachmentUploadQueue = Promise.resolve();
let pendingAttachmentUploads = 0;
let composerDraftId = 0;
let activeUploadController = null;

function beginComposerDraft() {
  composerDraftId++;
  activeUploadController?.abort();
}
const composerDraftKey = threadId => threadId || 'new';
function storedComposerDraft(key) {
  try {
    const images = JSON.parse(localStorage.getItem('lezi:draft-images:' + key) || '[]');
    return {
      text: localStorage.getItem('lezi:draft:' + key) || '',
      images: Array.isArray(images) ? images.filter(path => typeof path === 'string' && path) : [],
    };
  } catch { return {text: '', images: []}; }
}
function storeComposerDraft(key, {text, images}) {
  try {
    if (text) localStorage.setItem('lezi:draft:' + key, text);
    else localStorage.removeItem('lezi:draft:' + key);
    if (images.length) localStorage.setItem('lezi:draft-images:' + key, JSON.stringify(images));
    else localStorage.removeItem('lezi:draft-images:' + key);
  } catch {}
}
const activeComposerDraftKey = () => composerDraftKey(state.active?.id);
const draftSync = createDraftSync({
  readLocal: storedComposerDraft,
  writeLocal: storeComposerDraft,
  activeKey: activeComposerDraftKey,
  render: populateComposerDraft,
  onConflict: () => toast('Draft changes from two devices were merged'),
});
function readComposerDraft(threadId=state.active?.id) {
  return storedComposerDraft(composerDraftKey(threadId)).text;
}
function saveComposerDraft(text=$('#prompt').value, threadId=state.active?.id) {
  const key = composerDraftKey(threadId), draft = storedComposerDraft(key);
  if (text === draft.text) return;
  storeComposerDraft(key, {...draft, text});
  draftSync.changed(key);
}
function readComposerImages(threadId=state.active?.id) {
  return storedComposerDraft(composerDraftKey(threadId)).images;
}
function saveComposerImages(images=state.composerImages, threadId=state.active?.id) {
  const key = composerDraftKey(threadId), draft = storedComposerDraft(key);
  if (JSON.stringify(images) === JSON.stringify(draft.images)) return;
  storeComposerDraft(key, {...draft, images});
  draftSync.changed(key);
}
function hasComposerContent(){
  return Boolean($('#prompt').value.trim()||state.composerImages.length);
}
function populateComposerDraft(){
  $('#prompt').value=readComposerDraft();
  state.composerImages=readComposerImages();
  renderContextTray();
  resizePrompt();
}
function restoreComposerDraft() {
  populateComposerDraft();
  draftSync.refresh(activeComposerDraftKey());
}
window.addEventListener('focus', () => draftSync.refresh(activeComposerDraftKey()));
setInterval(() => {
  if (!document.hidden) draftSync.refresh(activeComposerDraftKey());
}, 5000);
function syncAttachmentUploadControls() {
  const uploading = pendingAttachmentUploads > 0;
  attachmentButton.disabled = uploading;
  if(uploading){if(attachmentButton.getAttribute('aria-busy')!=='true')beginPending(attachmentButton)}else endPending(attachmentButton);
  attachmentButton.setAttribute('aria-label',t(uploading?'Uploading attachments…':'Attach files'));
  const stopAvailable = Boolean(activeTurnId()) && !hasComposerContent();
  $('#sendButton').disabled = uploading && !stopAvailable;
  $('#queueMessageButton').disabled = uploading;
}

attachmentButton.onclick = () => attachmentInput.click();
attachmentInput.onchange = () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  queueAttachmentUploads(files);
};
$('#prompt').addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const isImage = file => file?.type.startsWith('image/');
  const images = [...clipboard.files].filter(isImage);
  const files = images.length ? images : [...clipboard.items]
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(isImage);
  if (!files.length) return;
  if (!clipboard.getData('text/plain')) event.preventDefault();
  queueAttachmentUploads(files.map(file => {
    if (file.name) return file;
    const extension = file.type.split('/')[1].split('+')[0].replace(/[^a-z0-9]/gi, '');
    return new File([file], `clipboard-image.${extension || 'png'}`, { type: file.type });
  }));
});
function queueAttachmentUploads(files) {
  if (!files.length) return;
  const draftId = composerDraftId;
  const draftIsCurrent = () => composerDraftId === draftId;
  pendingAttachmentUploads++;
  syncAttachmentUploadControls();
  attachmentUploadQueue = attachmentUploadQueue.then(async () => {
    const controller = new AbortController();
    activeUploadController = controller;
    try { await uploadAttachmentFiles(files, draftIsCurrent, controller.signal); }
    finally { if (activeUploadController === controller) activeUploadController = null; }
  }).finally(() => {
    pendingAttachmentUploads--;
    syncAttachmentUploadControls();
  });
}
async function uploadAttachmentFiles(files, draftIsCurrent, signal) {
  const prompt = $('#prompt');
  for (const file of files) {
    if (!draftIsCurrent()) break;
    try {
      const response = await fetch(`/api/files/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
        signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.path) {
        const message = response.status === 404
          ? 'The server does not support uploads. Restart Lavendock and reload the page.'
          : `Upload failed (HTTP ${response.status})`;
        throw new Error(result?.error || message);
      }
      if (!draftIsCurrent()) break;
      if (/^image\/(?:png|jpeg|gif|webp)$/i.test(file.type) ||
          (!file.type && /\.(?:png|jpe?g|gif|webp)$/i.test(file.name))) {
        state.composerImages.push(result.path);
        saveComposerImages();
        renderContextTray();
      } else {
        prompt.value += `${prompt.value ? '\n' : ''}Attached file: ${JSON.stringify(result.path)}`;
      }
      resizePrompt();
    } catch (error) {
      if (error?.name === 'AbortError' || !draftIsCurrent()) break;
      toast(t('{file}: {error}',{file:file.name,error:t(error.message)}));
    }
  }
}

async function startComposerThread(originChanged){
  const projectless=state.projectless;
  const cwd=$('#projectPath').textContent.replace(/^~/,state.config.home);
  const {thread}=await rpc('thread/start',{cwd,model:state.selectedModel,...permissionThreadPolicy(),sessionStartSource:'startup'});
  if(originChanged())return false;
  state.active=addStartedThread({...thread,projectless});
  rememberActiveThread(state.active.id);
  desk.save();
  desk.enter();
  renderContextUsage();
  renderHeader();
  renderThreads();
  $('#conversation').innerHTML='';
  return true;
}

const goalDialog=$('#goalDialog'), goalObjective=$('#goalObjective');
const goalStatusLabels={
  active:'In progress',paused:'Paused',blocked:'Blocked',
  usageLimited:'Usage limit reached',budgetLimited:'Token budget exhausted',complete:'Completed',
};
let goalView=null;

function renderGoalView(view){
  const {goal,busy,loaded}=view;
  $('#goalStatus').textContent=loaded?(goal?goalStatusLabels[goal.status]||goal.status:'No goal set yet'):'Loading…';
  $('#goalError').textContent=view.error;
  $('#goalError').hidden=!view.error;
  goalObjective.disabled=!loaded;
  goalObjective.readOnly=busy;
  $('#goalSave').disabled=busy||!loaded||!goalObjective.value.trim();
  $('#goalSave').textContent=goal?'Save goal':'Set goal';
  $('#goalClear').hidden=!goal;
  $('#goalClear').disabled=busy;
  const toggle=$('#goalToggle');
  toggle.hidden=!goal||goal.status==='complete';
  toggle.disabled=busy;
  toggle.textContent=goal?.status==='active'?'Pause goal':'Resume goal';
}

function updateGoalView(view,goal){
  if(view.loaded&&goalObjective.value===(view.goal?.objective??''))goalObjective.value=goal?.objective??'';
  view.goal=goal;
  renderGoalView(view);
}

async function openGoalCommand(command){
  if(goalDialog.open)return;
  closeComposerAutocomplete();
  const objective=command.trim().match(/^\/goal\s+([\s\S]+)$/)?.[1]?.trim()||'';
  const view={threadId:state.active?.id,draftId:composerDraftId,goal:null,loaded:!state.active,busy:false,error:''};
  goalView=view;
  goalObjective.value=objective;
  const prompt=$('#prompt');
  if(!objective){
    prompt.value='';
    resizePrompt();
  }
  renderGoalView(view);
  goalDialog.showModal();
  if(view.threadId){
    try{
      const {goal}=await rpc('thread/goal/get',{threadId:view.threadId});
      if(goalView!==view)return;
      view.goal=goal;
      view.loaded=true;
      goalObjective.value=objective||(goal?.objective??'');
      renderGoalView(view);
    }catch(error){
      if(goalView!==view)return;
      view.error=error.message;
      $('#goalStatus').textContent='';
      $('#goalError').textContent=view.error;
      $('#goalError').hidden=false;
    }
  }
  if(goalView===view&&view.loaded)goalObjective.focus();
}

async function changeGoal(action){
  const view=goalView;
  if(!view?.loaded||view.busy)return;
  const objective=goalObjective.value.trim();
  if(action==='save'&&!objective)return;
  if(action==='clear'&&!confirm(t("Remove this chat's goal?")))return;
  view.busy=true;
  view.error='';
  renderGoalView(view);
  const originChanged=()=>view.draftId!==composerDraftId||Boolean(view.threadId&&view.threadId!==state.active?.id);
  const sourceThreadId=view.threadId??null;
  const submittedPrompt=$('#prompt').value;
  try{
    if(originChanged())return;
    if(!view.threadId){
      if(!await startComposerThread(originChanged))return;
      view.threadId=state.active.id;
      view.draftId=composerDraftId;
    }
    const params={threadId:view.threadId,origin:'user'};
    if(action==='clear'){
      await rpc('thread/goal/clear',params);
      if(goalView===view){
        view.goal=null;
        goalObjective.value='';
      }
    }else{
      const update=action==='save'?{objective}:{status:view.goal.status==='active'?'paused':'active'};
      if(sourceThreadId&&update.status!=='paused'&&state.active?.id===view.threadId&&state.active.canAcceptDirectInput!==true)await resumeActiveThread();
      if(originChanged())return;
      const {goal}=await rpc('thread/goal/set',{...params,...update});
      if(goalView===view){
        view.goal=goal;
        if(action==='save')goalObjective.value=goal.objective;
      }
      if(action==='save'&&/^\/goal\s/.test(submittedPrompt.trim())){
        if(readComposerDraft(sourceThreadId)===submittedPrompt)saveComposerDraft('',sourceThreadId);
        if(!originChanged()&&$('#prompt').value===submittedPrompt){
          $('#prompt').value='';
          resizePrompt();
        }
      }
    }
  }catch(error){
    view.error=error.message;
    if(goalView!==view)toast(error.message);
  }finally{
    view.busy=false;
    if(goalView===view)renderGoalView(view);
  }
}
$('#goalClose').onclick=()=>goalDialog.close();
goalDialog.addEventListener('close',()=>{if(!goalDialog.open)goalView=null});
goalObjective.oninput=()=>{if(goalView)renderGoalView(goalView)};
$('#goalForm').onsubmit=event=>{event.preventDefault();void changeGoal('save')};
$('#goalToggle').onclick=()=>void changeGoal('toggle');
$('#goalClear').onclick=()=>void changeGoal('clear');

const openDots = createDotsPanel(t, syncOverlayPanelMode);
$('#openDots').onclick = () => { setMobileSidebarOpen(false); openDots(); };
function openDotsCommand(id) {
  $('#prompt').value = '';
  saveComposerDraft('');
  resizePrompt();
  openDots(id === 'dot');
}
async function submitPrompt(event,answer){
  event?.preventDefault();
  closeComposerAutocomplete();
  closePermissionMenu();
  const input=$('#prompt'),text=answer??input.value.trim(),turnId=activeTurnId();
  const isAnswer=answer!==undefined;
  const queueMessage=!isAnswer&&event?.submitter===$('#queueMessageButton');
  if(!isAnswer && (text === '/dot' || text === '/dots')) {
    openDotsCommand(text.slice(1));
    return;
  }
  if(!isAnswer&&/^\/goal(?:\s|$)/.test(text)){
    openGoalCommand(text);
    return;
  }
  const originThreadId=state.active?.id||null,draftId=composerDraftId;
  const images=isAnswer?[]:state.composerImages,hasContent=Boolean(text||images.length);
  const originChanged=()=>composerDraftId!==draftId||(Boolean(originThreadId)&&state.active?.id!==originThreadId);
  if(!isAnswer&&pendingAttachmentUploads&&!(turnId&&!hasContent))return;
  if(turnId&&!hasContent){
    if(state.active){
      try{await rpc('turn/interrupt',{threadId:originThreadId,turnId})}
      catch(error){
        if(originChanged())return;
        if(bridgeErrorCode(error)===NO_ACTIVE_TURN){
          if(activeTurnId()===turnId)setActiveTurnId('');
          scheduleActiveThreadSync(0);
        }else if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200);
      }
    }
    return;
  }
  if(!hasContent)return;
  const turnInput=images.map(path=>({type:'localImage',path}));
  if(text)turnInput.unshift({type:'text',text,text_elements:[]});
  followLatest(true);
  if(!state.active)resetActiveThreadSync();
  const mentions=state.composerMentions;
  if(!isAnswer){
    input.value='';
    state.composerMentions=[];
    state.composerImages=[];
    saveComposerImages();
    renderContextTray();
    resizePrompt();
  }

  const restoreInput=()=>{
    if(isAnswer)return;
    if(originChanged()){
      const saved=readComposerDraft(originThreadId);
      if(text)saveComposerDraft(saved&&saved!==text?text+'\n'+saved:text,originThreadId);
      saveComposerImages([...new Set([...images,...readComposerImages(originThreadId)])],originThreadId);
      return;
    }
    if(text)input.value=input.value&&input.value!==text?text+'\n'+input.value:text;
    state.composerMentions=mentions;
    state.composerImages=[...new Set([...images,...state.composerImages])];
    saveComposerImages();
    renderContextTray();
    resizePrompt();
  };

  if(turnId&&state.active&&queueMessage){
  const cwd=state.active.cwd;
  try{
    await rpc('host/queue',{action:'add',threadId:originThreadId,params:{input:turnInput,model:state.selectedModel,effort:$('#effortSelect').value,cwd,...permissionTurnPolicy(cwd)}});
  }catch(e){
    restoreInput();
    toast(e.message);
  }
  return;
}
if(turnId&&state.active){let resumed=false;const steer=async(id,forceResume=false)=>{if(forceResume||state.active?.canAcceptDirectInput!==true){await resumeActiveThread();resumed=true;if(originChanged())throw createBridgeError('Turn recovery superseded by navigation',NO_ACTIVE_TURN)}await rpc('turn/steer',{threadId:originThreadId,expectedTurnId:id,input:turnInput});if(!originChanged())scheduleActiveThreadSync(0)};try{await steer(turnId);return true}catch(error){if(originChanged()){restoreInput();return}let failure=error;if(!resumed&&bridgeErrorCode(error)===THREAD_NOT_FOUND){try{await steer(turnId,true);return true}catch(resumeError){failure=resumeError}}if(bridgeErrorCode(failure)!==NO_ACTIVE_TURN){restoreInput();if(!failure?.silentTransportSwitch)toast(t(threadInputErrorMessage(failure)),5200);return}if(activeTurnId()===turnId)setActiveTurnId('');await syncActiveThread();if(originChanged()){restoreInput();return}const refreshed=activeTurnId();if(refreshed&&refreshed!==turnId){try{await steer(refreshed);return true}catch(refreshError){if(originChanged()){restoreInput();return}if(bridgeErrorCode(refreshError)!==NO_ACTIVE_TURN){restoreInput();if(!refreshError?.silentTransportSwitch)toast(t(threadInputErrorMessage(refreshError)),5200);return}if(activeTurnId()===refreshed)setActiveTurnId('')}}}}if(originChanged()){restoreInput();return}if(turnId&&!state.active)setActiveTurnId('');let optimisticId=null;try{if(!state.active){if(!await startComposerThread(originChanged)){restoreInput();return}}else if(state.active.canAcceptDirectInput!==true)await resumeActiveThread();if(originChanged()){restoreInput();return}const optimistic={id:'local-'+Date.now(),type:'userMessage',content:turnInput};optimisticId=optimistic.id;upsertItem(optimistic,'optimistic');await rpc('turn/start',{threadId:state.active.id,input:turnInput,model:state.selectedModel,effort:$('#effortSelect').value,cwd:state.active.cwd,...permissionTurnPolicy(state.active.cwd)});return true;}catch(error){if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}restoreInput();if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200)}}
function threadSummarySignature(threads){return JSON.stringify(threads.map(thread=>[thread.id,thread.updatedAt,thread.recencyAt,thread.status,thread.cwd,thread.sidebarProject]))}
function applyThreadSummaries(threads){
  const previousKey=currentSidebarProjectKey();
  const nextSignature=threadSummarySignature(threads),changed=nextSignature!==threadListSignature;
  threadListSignature=nextSignature;
  state.threads=threads;
  const summary=state.active&&threads.find(thread=>thread.id===state.active.id);
  if(summary){
    const {turns,status:previousStatus}=state.active;
    state.active={...state.active,...summary,sidebarProject:summary.sidebarProject,turns};
    if(previousStatus?.type==='notLoaded')void subscribeToLoadedThread(summary);
    if(summary.status?.type==='active')scheduleActiveThreadSync(0);
  }
  if(changed||previousKey!==currentSidebarProjectKey())renderThreads();
}
function scheduleThreadListRefresh(delay=THREAD_LIST_POLL_MS){clearTimeout(threadListTimer);threadListTimer=setTimeout(refreshThreadList,document.visibilityState==='hidden'?Math.max(delay,8000):delay)}
async function refreshThreadList(){if(threadListInFlight){scheduleThreadListRefresh(1000);return}threadListInFlight=true;try{const result=await rpc('thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc'});applyThreadSummaries(result.data||[])}catch{}finally{threadListInFlight=false;scheduleThreadListRefresh()}}
function refreshThreadsSoon(){scheduleThreadListRefresh(600)}
function resetActiveThreadSync(){finishConversationRead();activeThreadSyncGeneration++;clearTimeout(activeThreadSyncTimer);activeThreadSyncTimer=null;activeThreadSyncSignature=''}
function scheduleActiveThreadSync(delay=ACTIVE_THREAD_SYNC_IDLE_MS){clearTimeout(activeThreadSyncTimer);if(!state.active)return;activeThreadSyncTimer=setTimeout(syncActiveThread,document.visibilityState==='hidden'?Math.max(delay,6000):delay)}
async function latestThreadTurn(threadId){try{const live=await rpc('host/thread/live',{threadId});if(live?.active&&live.turn)return live.turn}catch{}try{const result=await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'full'});return result.data?.[0]||null}catch{const result=await rpc('thread/read',{threadId,includeTurns:true});return result.thread?.turns?.at(-1)||null}}
function activeTurnId(){return $('#sendButton')?.dataset.turnId||''}
function syncConversationQuestions(root){
  if(syncAsyncQuestions(root))syncComposerSubmitState();
}
function syncComposerSubmitState(){const button=$('#sendButton');if(!button)return;const mode=activeTurnId()?(hasComposerContent()?'steer':'stop'):'send',answering=Boolean($('#conversation .async-questions[data-pending]')),label=mode==='stop'?'Stop':'Send message';button.dataset.submitMode=mode;button.classList.toggle('stop',mode==='stop');button.classList.toggle('steer',mode==='steer');button.innerHTML=codexIcon(mode==='stop'?'square':'arrowUp');button.title=t(label);button.setAttribute('aria-label',t(label));$('#queueMessageButton').hidden=mode!=='steer'||answering;syncAttachmentUploadControls()}
function syncTurnWorkingIndicator(){
  const root=$('#conversation'),current=root.querySelector('.turn-working');
  const turnId=state.connected?activeTurnId():'';
  const previousTurn=current?.closest('[data-turn-id]');
  if(current&&previousTurn?.dataset.turnId===turnId)return;
  current?.remove();
  if(previousTurn&&!previousTurn.querySelector('.turn-event-stream > *, .turn-final-slot > *'))previousTurn.remove();
  if(!turnId)return;
  const turn=ensureTurnTimeline(turnId,root);
  const indicator=document.createElement('div');
  indicator.className='turn-working';
  indicator.setAttribute('role','status');
  indicator.innerHTML='<span class="turn-working-spinner" aria-hidden="true"></span><span data-i18n-ui>Working</span>';
  turn.append(indicator);
}
function setActiveTurnId(turnId=''){const button=$('#sendButton');if(!button)return;button.dataset.turnId=turnId||'';syncComposerSubmitState();syncTurnWorkingIndicator()}
function syncTurnRuntime(turn){const active=turn?.status==='inProgress';if(active)setActiveTurnId(turn.id);else if(activeTurnId()===turn?.id)setActiveTurnId('')}
function syncTurnSnapshot(turn,threadId=state.active?.id){if(!turn||!threadId||threadId!==state.active?.id)return false;const root=$('#conversation'),nearBottom=nearConversationBottom(root),turns=state.active.turns||[],index=turns.at(-1)?.id===turn.id?turns.length-1:turns.findIndex(existing=>existing.id===turn.id);if(index<0)turns.push(turn);else turns[index]=turn;state.active.turns=turns;root.querySelectorAll('.conversation-loading').forEach(node=>node.remove());renderTurn(turn,root);syncConversationQuestions(root);syncTurnRuntime(turn);if(nearBottom&&!readingHistory)scrollBottom();return true}
function syncActiveThread(){if(activeThreadSyncPromise){if(activeThreadSyncPromiseGeneration===activeThreadSyncGeneration)return activeThreadSyncPromise;return activeThreadSyncPromise.then(()=>syncActiveThread())}activeThreadSyncPromiseGeneration=activeThreadSyncGeneration;activeThreadSyncPromise=runActiveThreadSync().finally(()=>{activeThreadSyncPromise=null});return activeThreadSyncPromise}
async function runActiveThreadSync(){if(!state.active){scheduleActiveThreadSync();return}const generation=activeThreadSyncGeneration,threadId=state.active.id;let nextDelay=ACTIVE_THREAD_SYNC_IDLE_MS;try{const turn=await latestThreadTurn(threadId);if(generation!==activeThreadSyncGeneration||threadId!==state.active?.id)return;if(turn){const signature=JSON.stringify(turn);nextDelay=turn.status==='inProgress'?ACTIVE_THREAD_SYNC_ACTIVE_MS:ACTIVE_THREAD_SYNC_IDLE_MS;if(signature!==activeThreadSyncSignature){activeThreadSyncSignature=signature;syncTurnSnapshot(turn,threadId)}}}catch{}finally{if(generation===activeThreadSyncGeneration&&threadId===state.active?.id)scheduleActiveThreadSync(nextDelay)}}
function resizePrompt(){const e=$('#prompt');e.style.height='auto';e.style.height=Math.min(190,e.scrollHeight)+'px';saveComposerDraft(e.value);syncComposerSubmitState()}
function scrollBottom(){
  const generation=activeThreadSyncGeneration;
  requestAnimationFrame(()=>{
    const root=$('#conversation');
    if(!readingHistory&&generation===activeThreadSyncGeneration){root.scrollTop=root.scrollHeight;historyScrollTop=root.scrollTop}
  });
}
function scrollOpenedThreadToBottom(){const root=$('#conversation'),generation=activeThreadSyncGeneration,apply=()=>{if(!readingHistory&&generation===activeThreadSyncGeneration){root.scrollTop=root.scrollHeight;historyScrollTop=root.scrollTop}};requestAnimationFrame(()=>{apply();requestAnimationFrame(apply)})}
function formatAge(ms){
  const minutes=Math.floor((Date.now()-ms)/60000);
  if(minutes<1)return '<1min';
  if(minutes<60)return minutes+'min';
  if(minutes<1440)return Math.floor(minutes/60)+'h';
  const days=Math.floor(minutes/1440);
  if(days<30)return days+'d';
  return days<365?Math.floor(days/30)+'mo':Math.floor(days/365)+'y';
}
function escapeHtml(v=''){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(text,duration=2200){const e=$('#toast');e.textContent=t(text);e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),duration)}
function syncSummaryPanel(){const workspace=state.projectless?'No project':($('#projectName').textContent||'Local workspace');$('#summaryWorkspace').textContent=workspace;$('#summaryBranch').textContent=state.projectless?'':state.active?.source==='remote'?'Remote workspace':'Local workspace'}
function overlayPanelsEnabled(){
  return matchMedia('(max-width:1200px)').matches && !$('#dotsDialog').matches('.dots-docked[open]');
}
function setOverlayBackgroundInert(inert){
  $('.topbar').inert=inert;
  $('#sidebar').inert=inert||(document.documentElement.classList.contains('mobile-device')&&!document.body.classList.contains('mobile-sidebar-open'));
  const contentInert=inert||document.body.classList.contains('mobile-sidebar-open');
  $('.conversation-shell').inert=contentInert;
  $('.bottom-panel').inert=contentInert||$('.bottom-panel').hidden;
}
function focusPanel(panel,closeButton){if(!overlayPanelsEnabled())return;setOverlayBackgroundInert(true);panel.setAttribute('aria-modal','true');requestAnimationFrame(()=>closeButton.focus())}
function restorePanelFocus(panel,target){panel.setAttribute('aria-modal','false');if(!document.body.classList.contains('side-panel-open')&&!document.body.classList.contains('summary-panel-open'))setOverlayBackgroundInert(false);if(overlayPanelsEnabled()&&target?.isConnected)requestAnimationFrame(()=>target.focus())}
function syncOverlayPanelMode(){const overlay=overlayPanelsEnabled(),sideOpen=document.body.classList.contains('side-panel-open'),summaryOpen=document.body.classList.contains('summary-panel-open');setOverlayBackgroundInert(overlay&&(sideOpen||summaryOpen));$('#sidePanel').setAttribute('aria-modal',String(overlay&&sideOpen));$('#summaryPanel').setAttribute('aria-modal',String(overlay&&summaryOpen));if(overlay){const panel=summaryOpen?$('#summaryPanel'):sideOpen?$('#sidePanel'):null,close=summaryOpen?$('#closeSummaryPanel'):sideOpen?$('#closeSidePanel'):null;if(panel&&close&&!panel.contains(document.activeElement))requestAnimationFrame(()=>close.focus())}renderChanges()}
function setBrowserStatus(text,tone='ready'){const status=$('#browserStatus');status.dataset.tone=tone;$('#browserStatusText').textContent=text}
function updateBrowserControls(){const current=browserState.history[browserState.index]||'';$('#browserBack').disabled=browserState.index<=0;$('#browserForward').disabled=browserState.index<0||browserState.index>=browserState.history.length-1;$('#browserRefresh').disabled=!current;for(const link of [$('#browserOpenExternal'),$('#browserNoticeExternal')]){link.hidden=!current;if(current)link.href=current}}
function showBrowserNotice(title,description){$('#browserNoticeTitle').textContent=title;$('#browserNoticeDescription').textContent=description;$('#browserNotice').hidden=false;$('#browserLoading').hidden=true;endPending($('#browserFrameShell'));setBrowserStatus(title,'error')}
function finishBrowserLoad(requestId){if(requestId!==browserState.loadRequest)return;clearTimeout(browserState.loadTimer);$('#browserLoading').hidden=true;$('#browserNotice').hidden=true;endPending($('#browserFrameShell'));setBrowserStatus('Loaded. If the page is blank, the site may block embedding.','loaded')}
function navigateBrowser(value,{push=true}={}){const result=normalizeBrowserUrl(value);if(result.error){showBrowserNotice('Invalid address',result.error);$('#browserUrl').setAttribute('aria-invalid','true');return false}const url=result.url;$('#browserUrl').removeAttribute('aria-invalid');$('#browserUrl').value=url;if(push&&browserState.history[browserState.index]!==url){browserState.history=browserState.history.slice(0,browserState.index+1);browserState.history.push(url);browserState.index=browserState.history.length-1}const requestId=++browserState.loadRequest,frame=$('#browserFrame');clearTimeout(browserState.loadTimer);$('#browserEmpty').hidden=true;$('#browserNotice').hidden=true;$('#browserLoading').hidden=false;frame.hidden=false;frame.setAttribute('sandbox',browserSandboxFor(url,location.href));beginPending($('#browserFrameShell'));setBrowserStatus('Loading page...','loading');updateBrowserControls();frame.onload=()=>finishBrowserLoad(requestId);frame.onerror=()=>requestId===browserState.loadRequest&&showBrowserNotice('Page could not be loaded','The site did not complete the embedded request. Open it externally to continue.');frame.src=url;browserState.loadTimer=setTimeout(()=>{if(requestId===browserState.loadRequest)showBrowserNotice('Page may have blocked embedding','This site did not finish loading in the panel. It may block embedded browsers; you can open it externally instead.')},10000);return true}
function moveBrowserHistory(delta){const next=browserState.index+delta;if(next<0||next>=browserState.history.length)return;browserState.index=next;navigateBrowser(browserState.history[next],{push:false});updateBrowserControls()}
const rightPanelResize = $('#rightPanelResize');
const rightPanelPreference = 'lezi:rightPanelWidth';
const appShell = $('.app-shell');
const preferredRightWidth = Number(localStorage.getItem(rightPanelPreference));
if (preferredRightWidth >= 280 && Number.isFinite(preferredRightWidth)) {
  document.body.style.setProperty('--right-panel-preferred', preferredRightWidth + 'px');
}

function rightPanelMetrics() {
  const panel = $('#sidePanel').hidden ? $('#summaryPanel') : $('#sidePanel');
  const sidebar = parseFloat(getComputedStyle(appShell).gridTemplateColumns) || 0;
  const style = getComputedStyle(appShell);
  const chatMinimum = parseFloat(style.getPropertyValue('--chat-min-width'));
  const dockedLimit = parseFloat(style.getPropertyValue('--right-panel-docked-max'));
  const available = Math.max(0, Math.floor(appShell.clientWidth - sidebar - chatMinimum));
  const max = Number.isFinite(dockedLimit) ? Math.min(available, dockedLimit) : available;
  return {panel, width: panel.offsetWidth, min: Math.min(280, max), max};
}

function setRightPanelWidth(target, save = false) {
  const {min, max} = rightPanelMetrics();
  const width = Math.round(Math.max(min, Math.min(max, target)));
  document.body.style.setProperty('--right-panel-preferred', width + 'px');
  if (save && width >= 280) localStorage.setItem(rightPanelPreference, String(width));
}

let rightPanelDrag;
rightPanelResize.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return;
  const {panel, width} = rightPanelMetrics();
  rightPanelDrag = {
    id: event.pointerId, x: event.clientX, width,
    scale: panel.getBoundingClientRect().width / width,
    previous: document.body.style.getPropertyValue('--right-panel-preferred'),
  };
  document.body.classList.add('right-panel-resizing');
  rightPanelResize.setPointerCapture(event.pointerId);
};
rightPanelResize.onpointermove = event => {
  if (rightPanelDrag?.id !== event.pointerId) return;
  const {x, width, scale} = rightPanelDrag;
  setRightPanelWidth(width + (x - event.clientX) / scale);
};
function finishRightPanelDrag(event, commit) {
  if (rightPanelDrag?.id !== event.pointerId) return;
  const {x, width, scale, previous} = rightPanelDrag;
  rightPanelDrag = undefined;
  if (commit && event.clientX !== x && rightPanelResize.offsetWidth) {
    setRightPanelWidth(width + (x - event.clientX) / scale, true);
  } else {
    document.body.style.setProperty('--right-panel-preferred', previous);
  }
  document.body.classList.remove('right-panel-resizing');
}
rightPanelResize.onpointerup = event => finishRightPanelDrag(event, true);
rightPanelResize.onlostpointercapture = event => finishRightPanelDrag(event, false);
rightPanelResize.onkeydown = event => {
  const {width, min, max} = rightPanelMetrics();
  const target = {ArrowLeft: width + 24, ArrowRight: width - 24, Home: min, End: max}[event.key];
  if (target === undefined) return;
  event.preventDefault();
  setRightPanelWidth(target, true);
};

const rightPanelObserver = new ResizeObserver(() => {
  if (!rightPanelResize.offsetWidth) return;
  const {panel, width, min, max} = rightPanelMetrics();
  rightPanelResize.setAttribute('aria-controls', panel.id);
  rightPanelResize.setAttribute('aria-valuemin', min);
  rightPanelResize.setAttribute('aria-valuemax', max);
  rightPanelResize.setAttribute('aria-valuenow', width);
});
for (const node of [appShell, rightPanelResize, $('#sidePanel'), $('#summaryPanel')]) {
  rightPanelObserver.observe(node);
}

function openBrowserPanel(){const tab=$('#utilityTab');tab.textContent=t('Built-in browser');tab.dataset.sidePanelTab='browser';tab.hidden=false;setSidePanelOpen(true,false);setSidePanelView('browser',t('Built-in browser'));updateBrowserControls();if(browserState.index<0&&!overlayPanelsEnabled())requestAnimationFrame(()=>$('#browserUrl').focus())}
function setSidePanelView(view,title){const results=view==='artifacts';$('#artifactPanel').hidden=!results;if(results)artifactMenu.render(true);const launcher=view==='launcher',review=view==='review',files=view==='files',browser=view==='browser',terminal=view==='terminal',sideTask=view==='side-task',git=view==='git',preview=view==='preview',chromium=view==='chromium';$('#chromiumPanel').hidden=!chromium;syncChromiumPanel();$('#previewPanel').hidden=!preview;$('#gitPanel').hidden=!git;$('#sidePanelLauncher').hidden=!launcher;$('#reviewPanelContent').hidden=!review;$('#browserPanel').hidden=!browser;$('#sideTerminalPanel').hidden=!terminal;$('#sideTaskPanel').hidden=!sideTask;$('#filesPanel').hidden=!files;for(const tab of document.querySelectorAll('.side-panel-tab')){const selected=tab.dataset.sidePanelTab===view;tab.classList.toggle('active',selected);tab.setAttribute('aria-selected',String(selected))}$('#newTab').hidden=false;if(review)$('#reviewTab').hidden=false;if(results||files||browser||terminal||sideTask||git||preview||chromium)$('#utilityTab').hidden=false;$('#sidePanelTitle').textContent=title||(launcher?'New tab':review?t('File changes'):$('#utilityTab').textContent);renderChanges();if(files)renderSideFiles(true);if(git)void gitPanel.refresh(true);if(preview)previewPanel.show();if(terminal)requestAnimationFrame(()=>{initializeTerminal(terminalStates.side);fitTerminal(terminalStates.side);terminalStates.side.term?.focus()});if(sideTask)renderSideTasks();if(overlayPanelsEnabled()&&document.body.classList.contains('side-panel-open'))requestAnimationFrame(()=>$('#closeSidePanel').focus())}
function openReviewPanel(review=null){state.activeReview=review||[...state.turnDiffs.values()].at(-1)||state.activeReview;setSidePanelOpen(true,false);setSidePanelView('review',t('File changes'))}
const chromiumPanel = createChromiumPanel($('#chromiumPanel'), t);
function syncChromiumPanel() {
  chromiumPanel.setVisible(!$('#sidePanel').hidden && !$('#chromiumPanel').hidden);
}
document.addEventListener('visibilitychange', syncChromiumPanel);
const previewPanel = createPreviewPanel($('#previewPanel'), {ports: () => state.config.previewPorts || [], t});
const gitPanel = createGitPanel($('#gitPanel'), {
  activeRoot: activeWorkspaceRoot, t,
  onChange: root => {
    if (root !== activeWorkspaceRoot()) return;
    void syncWorkspaceContext(root);
    if ($('#filesPanel').hidden) sideFilesRoot = undefined;
    else renderSideFiles(true);
  },
});
let sideFilesRoot;
let sideFilesController;
let workspaceFileState;
let workspaceFileRequest;
let monacoModule;

function loadWorkspaceEditor() {
  if (!monacoModule) {
    const styles = document.createElement('link');
    styles.rel = 'stylesheet';
    styles.href = '/workspace-editor/workspace-editor.css';
    const ready = new Promise((resolve, reject) => {
      styles.onload = resolve;
      styles.onerror = reject;
    });
    document.head.append(styles);
    monacoModule = Promise.all([import(new URL('workspace-editor.js', styles.href).href), ready])
      .then(([module]) => module)
      .catch(() => {
        styles.remove();
        monacoModule = null;
        return null;
      });
  }
  return monacoModule;
}

function workspaceEditorValue(file) {
  return file.editor?.value() ?? $('#workspaceFileContent').value;
}

function syncWorkspaceFileControls() {
  $('#workspaceFileSave').disabled = workspaceFileState?.saving || !workspaceFileDirty();
  const compare = $('#workspaceFileCompare');
  compare.hidden = !workspaceFileState?.editor;
  compare.setAttribute('aria-pressed', String(!!workspaceFileState?.comparing));
}

function activeWorkspaceRoot() {
  if (state.active) return state.active.projectless ? null : state.active.cwd;
  return state.projectless ? null : state.workspaceContext?.cwd;
}

function renderWorkspaceFile() {
  const panel = $('#workspaceFile');
  panel.hidden = !workspaceFileState || workspaceFileState.root !== activeWorkspaceRoot();
  $('#filesTree').hidden = !panel.hidden;
  $('#filesPanelHeader').hidden = !panel.hidden || !activeWorkspaceRoot();
}

function workspaceFileDirty() {
  return workspaceFileState?.revision && workspaceEditorValue(workspaceFileState) !== workspaceFileState.text;
}

function closeWorkspaceFile() {
  if (workspaceFileDirty() && !window.confirm(t('Discard unsaved file changes?'))) return false;
  workspaceFileRequest?.abort();
  workspaceFileState?.editor?.dispose();
  $('#workspaceMonaco').hidden = true;
  workspaceFileState = null;
  syncWorkspaceFileControls();
  renderWorkspaceFile();
  return true;
}

function setWorkspaceFileStatus(message = '') {
  const status = $('#workspaceFileStatus');
  status.textContent = t(message);
  status.hidden = !message;
}

function previewPath(root,path){
  const encoded=encodeURIComponent(path);
  if(previewKind(path)==='image'){
    openImageViewer(localImageUrl(path,root),path.split('/').pop(),path);
    return;
  }
  const link=document.createElement('a');
  link.dataset.filePreview=localDownloadUrl(encoded,root);
  link.dataset.fileReference=path;
  if(/\.(md|markdown)$/i.test(path))link.dataset.fileMarkdown='';
  void openFilePreview(link);
}
async function openWorkspaceFile(root, path) {
  if(root&&['image','pdf','video','audio','download'].includes(previewKind(path)))return previewPath(root,path);
  if (!root || workspaceFileState?.saving || !closeWorkspaceFile()) return;
  const file = {root, path, revision: null, text: ''};
  const query = new URLSearchParams({cwd: root, path});
  const controller = new AbortController();
  workspaceFileState = file;
  workspaceFileRequest = controller;
  const editor = $('#workspaceFileContent'), download = $('#workspaceFileDownload');
  editor.hidden = true;
  editor.value = '';
  $('#workspaceFileSave').disabled = true;
  $('#workspaceFilePath').textContent = shortPath(path);
  download.href = localDownloadUrl(encodeURIComponent(path), root);
  openUtilityPanel('files');
  renderWorkspaceFile();
  setWorkspaceFileStatus('Loading preview…');
  try {
    const response = await fetch('/api/workspace/file?' + query, {signal: controller.signal, cache: 'no-store'});
    if (!response.ok) throw new Error('File unavailable');
    const {text, revision} = await response.json();
    if (controller.signal.aborted) return;
    const module = matchMedia('(pointer: coarse)').matches ? null : await loadWorkspaceEditor();
    if (controller.signal.aborted) return;
    const host = $('#workspaceMonaco');
    if (module) {
      host.hidden = false;
      try {
        file.editor = module.createWorkspaceEditor(host, path, text, {
          label: t('File contents'),
          compareLabels: [t('Saved version'), t('Current edits')],
          onChange: syncWorkspaceFileControls,
          onSave: saveWorkspaceFile,
        });
      } catch {
        host.replaceChildren();
        host.hidden = true;
      }
    }
    if (!file.editor) {
      editor.value = text;
      editor.hidden = false;
    }
    file.text = workspaceEditorValue(file);
    file.revision = revision;
    syncWorkspaceFileControls();
    setWorkspaceFileStatus();
  } catch {
    if (!controller.signal.aborted) setWorkspaceFileStatus('Could not preview file');
  }
}

async function saveWorkspaceFile() {
  const file = workspaceFileState;
  if (!workspaceFileDirty() || file.saving) return;
  const button = $('#workspaceFileSave');
  const text = workspaceEditorValue(file);
  file.saving = true;
  button.disabled = true;
  const query = new URLSearchParams({cwd: file.root, path: file.path});
  try {
    const response = await fetch('/api/workspace/file?' + query, {
      method: 'PUT',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({text, revision: file.revision}),
    });
    if (response.status === 409) {
      setWorkspaceFileStatus('File changed on disk. Copy your edits before reopening it.');
      return;
    }
    if (!response.ok) throw new Error('Save failed');
    const saved = await response.json();
    file.revision = saved.revision;
    file.text = text;
    if (file.comparing) file.editor.compare(file.text);
    setWorkspaceFileStatus('File saved');
  } catch {
    setWorkspaceFileStatus('Could not save file');
  } finally {
    file.saving = false;
    button.disabled = !workspaceFileDirty();
  }
}

$('#workspaceFileBack').onclick = () => {
  if (workspaceFileState?.saving || !closeWorkspaceFile()) return;
  $('#filesTree').querySelector('button, summary')?.focus();
};
$('#workspaceFileSave').onclick = saveWorkspaceFile;
$('#workspaceFileContent').addEventListener('input', syncWorkspaceFileControls);
$('#workspaceFileCompare').onclick = () => {
  const file = workspaceFileState;
  if (!file?.editor) return;
  file.comparing = !file.comparing;
  file.editor.compare(file.comparing ? file.text : null);
  syncWorkspaceFileControls();
};

function workspaceTreeUrl(root, path) {
  return '/api/workspace/tree?' + new URLSearchParams({cwd: root, path});
}

async function changeWorkspaceTree(root, path, body) {
  const request = body instanceof FormData ? {body} : {
    headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  };
  try {
    const response = await fetch(workspaceTreeUrl(root, path), {method: 'POST', ...request});
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(t(error?.error || 'Could not complete the file operation'));
    }
    if (root === activeWorkspaceRoot()) renderSideFiles(true);
    toast(t(body.action === 'trash' ? 'Moved to .lezi-trash' : 'Project files updated'));
  } catch (error) {
    toast(error.message || t('Could not complete the file operation'), 5000);
  }
}

function workspaceEntryMenu(root, path, {directory = false, project = false, name} = {}) {
  const menu = document.createElement('details');
  menu.className = 'workspace-entry-menu';
  const trigger = document.createElement('summary');
  trigger.textContent = '⋯';
  trigger.setAttribute('aria-label', t('File actions') + ' · ' + name);
  const items = document.createElement('div');
  menu.append(trigger, items);
  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    document.querySelectorAll('.workspace-entry-menu[open]').forEach(other => {
      if (other !== menu) other.open = false;
    });
  });
  const action = (label, run) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t(label);
    button.onclick = () => { menu.open = false; run(); };
    items.append(button);
  };
  if (directory) {
    for (const [label, operation] of [['New file', 'create-file'], ['New folder', 'create-folder']]) {
      action(label, () => {
        const name = window.prompt(t(label));
        if (name) void changeWorkspaceTree(root, path, {action: operation, path, name});
      });
    }
    for (const [label, id] of [['Upload file', 'workspaceUploadFile'], ['Upload folder', 'workspaceUploadFolder']]) {
      action(label, () => {
        if (id === 'workspaceUploadFolder' && window.showDirectoryPicker) {
          void pickWorkspaceFolder(root, path);
          return;
        }
        const picker = $('#' + id);
        picker.workspaceTarget = {root, path};
        picker.click();
      });
    }
    const download = document.createElement('a');
    download.href = workspaceTreeUrl(root, path);
    download.download = '';
    download.textContent = t('Download folder (.tar.gz)');
    download.onclick = () => { menu.open = false; };
    items.append(download);
  }
  if (!project) {
    action('Rename or move', () => {
      const current = path.slice(root.replace(/[\\/]$/, '').length + 1);
      const destination = window.prompt(t('New path relative to the project'), current);
      if (destination && destination !== current) {
        void changeWorkspaceTree(root, path, {action: 'move', path, destination});
      }
    });
    action('Move to trash', () => {
      if (window.confirm(t('Move to project trash?') + '\n' + name)) {
        void changeWorkspaceTree(root, path, {action: 'trash', path});
      }
    });
  }
  return menu;
}

function uploadWorkspaceSelection(root, path, kind, paths, files, directories = []) {
  const size = files.reduce((total, file) => total + file.size, 0);
  if (size > workspaceTransferBytes || paths.length + directories.length > workspaceTransferEntries) {
    toast(t(size > workspaceTransferBytes ? 'Project transfer exceeds 50 MiB' : 'Project transfer exceeds 2,000 entries'), 5000);
    return;
  }
  const form = new FormData();
  form.set('kind', kind);
  form.set('paths', JSON.stringify(paths));
  form.set('directories', JSON.stringify(directories));
  for (const file of files) form.append('file', file, 'upload');
  toast(t('Uploading project files…'));
  void changeWorkspaceTree(root, path, form);
}

async function pickWorkspaceFolder(root, path) {
  try {
    const folder = await window.showDirectoryPicker();
    const files = [], paths = [], directories = [];
    async function walk(handle, relativePath) {
      if (files.length + directories.length >= workspaceTransferEntries) throw new Error('Project transfer exceeds 2,000 entries');
      if (handle.kind === 'directory') {
        directories.push(relativePath);
        for await (const child of handle.values()) {
          if (!isWorkspaceMetadata(child.name)) await walk(child, relativePath + '/' + child.name);
        }
      } else {
        files.push(await handle.getFile());
        paths.push(relativePath);
      }
    }
    await walk(folder, folder.name);
    uploadWorkspaceSelection(root, path, 'folder', paths, files, directories);
  } catch (error) {
    if (error.name !== 'AbortError') toast(t(error.message || 'Could not complete the file operation'), 5000);
  }
}

for (const id of ['workspaceUploadFile', 'workspaceUploadFolder']) {
  $('#' + id).addEventListener('change', event => {
    const picker = event.currentTarget;
    const target = picker.workspaceTarget;
    const files = Array.from(picker.files);
    picker.value = '';
    if (!target || !files.length) return;
    const directory = id === 'workspaceUploadFolder';
    const selection = files.map(file => ({file, path: directory ? file.webkitRelativePath : file.name}));
    const visible = selection.filter(({path}) => !path.split('/').slice(1).some(isWorkspaceMetadata));
    const directories = directory ? [selection[0].path.split('/')[0]] : [];
    uploadWorkspaceSelection(target.root, target.path, directory ? 'folder' : 'file',
      visible.map(item => item.path), visible.map(item => item.file), directories);
  });
}

function showFileTreeStatus(container,message,pending=false){
  const status=document.createElement('div');
  status.className='files-tree-status'+(pending?' inline-pending':'');
  status.setAttribute('role','status');
  status.textContent=t(message);
  container.replaceChildren(status);
}
async function loadFileTreeLevel(container,root,path,signal,expanded){
  const finish=beginPending(container);
  showFileTreeStatus(container,'Loading files…',true);
  try{
    const query=new URLSearchParams({workspaceRoot:root,path});
    const response=await fetch(`/api/folders?${query}`,{signal,cache:'no-store'});
    if(!response.ok)throw new Error('Could not load files');
    const {folders,files=[]}=await response.json();
    if(signal.aborted)return false;
    const entries=document.createDocumentFragment();
    for(const folder of folders){
      const directory=document.createElement('details');
      directory.className='workspace-tree-directory';
      directory.dataset.path=folder.path;
      const summary=document.createElement('summary');
      summary.className='files-tree-row';
      summary.innerHTML=`${codexIcon('chevronRight','files-tree-chevron')}${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      const children=document.createElement('div');
      children.className='files-tree-children';
      directory.append(summary,children);
      directory.ontoggle=async()=>{
        if(!directory.open||directory.dataset.loaded||signal.aborted)return;
        directory.dataset.loaded='true';
        if(!await loadFileTreeLevel(children,root,folder.path,signal,expanded))delete directory.dataset.loaded;
      };
      directory.open=expanded.has(folder.path);
      const row=document.createElement('div');
      row.className='workspace-entry';
      row.append(directory, workspaceEntryMenu(root, folder.path, {directory: true, name: folder.name}));
      entries.append(row);
    }
    for(const file of files){
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'files-tree-row files-tree-file';
      button.innerHTML = `${codexIcon('file')}<span>${escapeHtml(file.name)}</span>`;
      button.onclick = () => openWorkspaceFile(root, file.path);
      const row = document.createElement('div');
      row.className = 'workspace-entry';
      row.append(button, workspaceEntryMenu(root, file.path, {name: file.name}));
      entries.append(row);
    }
    if(entries.childNodes.length)container.replaceChildren(entries);
    else showFileTreeStatus(container,'This folder is empty');
    return true;
  }catch{
    if(!signal.aborted)showFileTreeStatus(container,'Could not load files');
    return false;
  }finally{finish()}
}
function renderSideFiles(force=false){
  void gitPanel.refresh();
  if($('#filesPanel').hidden||$('#sidePanel').hidden)return;
  const root = activeWorkspaceRoot();
  renderWorkspaceFile();
  if(!force&&root===sideFilesRoot)return;
  const tree=$('#filesTree');
  const expanded=new Set(root===sideFilesRoot
    ? [...tree.querySelectorAll('.workspace-tree-directory[open]')].map(directory=>directory.dataset.path)
    : []);
  sideFilesRoot=root;
  sideFilesController?.abort();
  const heading=$('#filesPanelRoot'), actions=$('#filesRootActions');
  heading.textContent=root?shortPath(root):'';
  heading.title=root||'';
  actions.replaceChildren();
  if(!root){showFileTreeStatus(tree,'No project folder for this chat');return}
  actions.append(workspaceEntryMenu(root, root, {directory: true, project: true, name: t('Project')}));
  sideFilesController=new AbortController();
  loadFileTreeLevel(tree,root,root,sideFilesController.signal,expanded);
}
function openUtilityPanel(kind){
  if(kind==='browser'){openBrowserPanel();return}
  if(kind==='chromium'&&!state.config.chromium)return;
  const title={artifacts:'Artifacts',terminal:'Terminal','side-task':'Subagents',files:'Project files',git:'Git',preview:'App preview',chromium:'Agent browser (Chromium)'}[kind];
  if(!title)return;
  const tab=$('#utilityTab');
  tab.textContent=t(title);
  tab.dataset.sidePanelTab=kind;
  setSidePanelOpen(true,false);
  setSidePanelView(kind,t(title));
}
function setSidePanelOpen(open,reset=true){const panel=$('#sidePanel'),trigger=$('#toggleSidePanel'),wasOpen=!panel.hidden;panel.inert=!open;if(open){setMobileSidebarOpen(false);setSummaryPanelOpen(false);if(!wasOpen){sidePanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('side-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true')}if(reset)setSidePanelView('launcher','New tab');if(!wasOpen)focusPanel(panel,$('#closeSidePanel'))}else{panel.hidden=true;document.body.classList.remove('side-panel-open','review-split-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,sidePanelReturnFocus);sidePanelReturnFocus=null}syncChromiumPanel()}
function setSummaryPanelOpen(open){if(open)updateSummary();const panel=$('#summaryPanel'),trigger=$('#toggleSummaryPanel');panel.inert=!open;if(open){setMobileSidebarOpen(false);setSidePanelOpen(false,false);summaryPanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('summary-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true');syncSummaryPanel();focusPanel(panel,$('#closeSummaryPanel'))}else{panel.hidden=true;document.body.classList.remove('summary-panel-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,summaryPanelReturnFocus);summaryPanelReturnFocus=null}}
function closeImageViewer(){const dialog=$('#imageViewer');if(dialog.open)dialog.close()}
function openImageViewer(source,title='Image',path=''){const dialog=$('#imageViewer'),image=$('#imageViewerImage');imageViewerReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;$('#imageViewerTitle').textContent=title||'Image';$('#imageViewerPath').textContent=path||title||'';$('#imageViewerError').hidden=true;image.hidden=false;image.alt=title||'';image.src=source;$('#imageViewerOriginal').href=source;if(!dialog.open)dialog.showModal();requestAnimationFrame(()=>$('#closeImageViewer').focus())}
const MAX_FILE_PREVIEW_BYTES=512*1024;
let filePreviewRequest;
async function readFilePreview(response){
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,text='';
  while(true){
    const {value,done}=await reader.read();
    if(done)return {text:text+decoder.decode(),truncated:false};
    const remaining=MAX_FILE_PREVIEW_BYTES-bytes;
    if(value.byteLength>remaining){
      text+=decoder.decode(value.subarray(0,remaining));
      await reader.cancel();
      return {text,truncated:true};
    }
    bytes+=value.byteLength;
    text+=decoder.decode(value,{stream:true});
  }
}
function showFilePreviewText(container,text,lineStart,lineEnd){
  const pre=document.createElement('pre');
  pre.className='file-preview-text';
  container.replaceChildren(pre);
  const lines=lineStart?text.split('\n'):null;
  if(!lines||lineStart>lines.length){pre.textContent=text;return}
  const end=Math.max(lineStart,lineEnd||0),mark=document.createElement('mark');
  mark.textContent=lines.slice(lineStart-1,end).join('\n');
  const prefix=lineStart>1?lines.slice(0,lineStart-1).join('\n')+'\n':'';
  const suffix=end<lines.length?'\n'+lines.slice(end).join('\n'):'';
  pre.append(prefix,mark,suffix);
  mark.scrollIntoView({block:'center'});
}
function stopFilePreview(){
  filePreviewRequest?.abort();
  for(const node of $('#filePreviewContent').querySelectorAll('audio,video,iframe')){
    node.removeAttribute('src');
    node.load?.();
    node.remove();
  }
}
async function openFilePreview(link){
  const url=URL.canParse(link.dataset.filePreview,location.origin)?new URL(link.dataset.filePreview,location.origin):null;
  if(!url)return;
  if(url.origin!==location.origin||url.pathname!=='/api/files/download')return;
  const dialog=$('#filePreview'),status=$('#filePreviewStatus'),content=$('#filePreviewContent');
  const path=link.dataset.fileReference||link.dataset.fileDownload||'';
  const filename=link.getAttribute('download')||path.split(/[\\/]/).at(-1)||t('File preview');
  const lineStart=Number(link.dataset.fileLineStart)||null,lineEnd=Number(link.dataset.fileLineEnd)||null;
  stopFilePreview();
  const request=new AbortController();
  filePreviewRequest=request;
  $('#filePreviewTitle').textContent=filename;
  $('#filePreviewPath').textContent=path;
  const download=$('#filePreviewDownload');
  download.href=url.href;
  download.download=filename;
  content.className='';
  content.replaceChildren();
  status.hidden=false;
  status.textContent=t('Loading preview…');
  const finish=beginPending(status);
  if(!dialog.open)dialog.showModal();
  dialog.querySelector('.file-preview-stage').scrollTop=0;
  try{
    const kind=previewKind(path)||'download';
    if(['pdf','audio','video','download'].includes(kind)){
      if(kind==='download'||(kind==='pdf'&&!navigator.pdfViewerEnabled))throw Error();
      url.pathname='/api/files/preview';
      const check=await fetch(url,{method:'HEAD',signal:request.signal,cache:'no-store'});
      if(!check.ok)throw Error();
      if(request.signal.aborted)return;
      const media=document.createElement(kind==='pdf'?'iframe':kind);
      media.title=filename;
      media.className='visual-preview';
      media.onerror=()=>{
        if(request.signal.aborted)return;
        media.remove();
        status.hidden=false;
        status.textContent=t('Preview unavailable. Download to open this file.');
      };
      if(kind!=='pdf'){media.controls=true;media.preload='metadata'}
      status.hidden=true;
      media.src=url.href;
      content.append(media);
      return;
    }
    const response=await fetch(url,{signal:request.signal,cache:'no-store'});
    if(!response.ok)throw new Error('Preview unavailable');
    const {text,truncated}=await readFilePreview(response);
    if(request.signal.aborted)return;
    status.hidden=!truncated&&Boolean(text);
    status.textContent=t(truncated?'Showing the first 512 KiB. Download for the full file.':'This file is empty');
    if(link.hasAttribute('data-file-markdown')&&!lineStart){
      content.className='message-text';
      content.innerHTML=renderFileMarkdown(text);
      for(const anchor of content.querySelectorAll('a[href]')){
        anchor.target='_blank';
        anchor.rel='noopener noreferrer';
      }
    }else showFilePreviewText(content,text,lineStart,lineEnd);
  }catch{
    if(request.signal.aborted)return;
    status.hidden=false;
    status.textContent=t('Preview unavailable. Download to open this file.');
  }finally{finish()}
}
$('#filePreview').addEventListener('click',event=>{if(event.target===event.currentTarget)event.currentTarget.close()});
$('#filePreview').addEventListener('close',()=>{if(!$('#filePreview').open)stopFilePreview()});
function currentTerminalCwd(){const path=state.active?.cwd||localStorage.getItem('codex-webui-project')||state.config.defaultCwd||$('#projectPath').textContent||'.';return path.startsWith('~')?state.config.home+path.slice(1):path}
function terminalIsVisible(terminalState){const host=$(`#${terminalState.hostId}`),panel=$(`#${terminalState.panelId}`);return host&&!host.hidden&&panel&&!panel.hidden}
function fitTerminal(terminalState){const host=$(`#${terminalState.hostId}`);if(!terminalState.fit||!terminalIsVisible(terminalState)||host.clientWidth<1||host.clientHeight<1)return;try{terminalState.fit.fit()}catch{}}
function sendTerminalResize(terminalState){const ws=terminalState.ws,term=terminalState.term;if(ws?.readyState===WebSocket.OPEN&&term)ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}))}
function connectTerminal(terminalState){if(terminalState.ws&&[WebSocket.OPEN,WebSocket.CONNECTING].includes(terminalState.ws.readyState))return;clearTimeout(terminalState.reconnectTimer);const proto=location.protocol==='https:'?'wss:':'ws:',host=$(`#${terminalState.hostId}`),ws=new WebSocket(`${proto}//${location.host}/terminal?cwd=${encodeURIComponent(currentTerminalCwd())}`);terminalState.ws=ws;ws.binaryType='arraybuffer';host.dataset.connected='false';ws.onopen=()=>{host.dataset.connected='true';setTimeout(()=>{if(ws.readyState===WebSocket.OPEN)terminalState.retried=false},5000);requestAnimationFrame(()=>{fitTerminal(terminalState);sendTerminalResize(terminalState);terminalState.term?.focus()})};ws.onmessage=async event=>{const data=event.data instanceof Blob?new Uint8Array(await event.data.arrayBuffer()):event.data instanceof ArrayBuffer?new Uint8Array(event.data):String(event.data);terminalState.term?.write(data)};ws.onerror=()=>ws.close();ws.onclose=event=>{host.dataset.connected='false';if(terminalState.ws===ws)terminalState.ws=null;if(event.code===1006&&terminalIsVisible(terminalState)&&!terminalState.retried){terminalState.retried=true;terminalState.reconnectTimer=setTimeout(()=>connectTerminal(terminalState),1500)}}}
function initializeTerminal(terminalState){if(terminalState.term){connectTerminal(terminalState);requestAnimationFrame(()=>fitTerminal(terminalState));return}const dark=true,host=$(`#${terminalState.hostId}`),term=new Terminal({cursorBlink:!reducedMotion.matches,cursorStyle:'block',fontFamily:'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace',fontSize:12,lineHeight:1.2,scrollback:5000,theme:dark?{background:'#181818',foreground:'#f2f2f2',cursor:'#f2f2f2',selectionBackground:'#3b4a5a'}:{background:'#ffffff',foreground:'#0d0d0d',cursor:'#0d0d0d',selectionBackground:'#c8dcf4'}}),fit=new FitAddon;term.loadAddon(fit);term.open(host);terminalState.term=term;terminalState.fit=fit;term.onData(data=>{const ws=terminalState.ws;if(ws?.readyState===WebSocket.OPEN)ws.send(new TextEncoder().encode(data))});term.onResize(()=>sendTerminalResize(terminalState));terminalState.resizeObserver=new ResizeObserver(()=>requestAnimationFrame(()=>fitTerminal(terminalState)));terminalState.resizeObserver.observe(host);connectTerminal(terminalState);globalThis.__codexTerminals=terminalStates;if(terminalState===terminalStates.bottom)globalThis.__codexTerminal={term,fit,state:terminalState}}
function setBottomPanelView(kind='launcher'){const launcher=kind==='launcher',terminal=kind==='terminal',labels={browser:['Browser','globe','Open Browser from the right panel to keep it beside the chat.'],files:['Files','folderOpen','Choose or switch the local project folder available to this WebUI.']};$('#bottomPanelLauncher').hidden=!launcher;$('#terminalHost').hidden=!terminal;$('#bottomPanelUtility').hidden=launcher||terminal;$('#bottomPanelTab').textContent=launcher?'New tab':terminal?'Terminal':labels[kind]?.[0]||'New tab';if(launcher)return;bottomPanelLastView=kind;if(terminal){initializeTerminal(terminalStates.bottom);requestAnimationFrame(()=>{fitTerminal(terminalStates.bottom);terminalStates.bottom.term?.focus()});return}const[title,icon,description]=labels[kind];$('#bottomPanelIcon').innerHTML=codexIcon(icon);$('#bottomPanelUtilityTitle').textContent=title;$('#bottomPanelDescription').textContent=description;const action=$('#bottomPanelAction');action.hidden=kind!=='files';action.textContent='Choose project folder';action.onclick=kind==='files'?openFolderPicker:null}
function setBottomPanelOpen(open){const panel=$('#bottomPanel');panel.inert=!open;panel.hidden=!open;document.body.classList.toggle('bottom-panel-open',open);$('#toggleBottomPanel').setAttribute('aria-pressed',String(open));$('#toggleBottomPanel').setAttribute('aria-expanded',String(open));if(open)setBottomPanelView(bottomPanelLastView||'launcher')}
function setMobileSidebarOpen(open){
  if(!document.documentElement.classList.contains('mobile-device'))return;
  const toggle=$('#toggleSidebar');
  document.body.classList.toggle('mobile-sidebar-open',open);
  toggle.setAttribute('aria-expanded',String(open));
  const panelOpen=document.body.matches('.side-panel-open,.summary-panel-open');
  setOverlayBackgroundInert(overlayPanelsEnabled()&&panelOpen);
  if(!open){
    if($('#sidebar').contains(document.activeElement)||$('#sidebarSearchPanel').contains(document.activeElement))toggle.focus();
    setSidebarSearchOpen(false);
    toggleAccountMenu(false);
  }
}
$('#toggleSidebar').onclick=()=>setMobileSidebarOpen($('#toggleSidebar').getAttribute('aria-expanded')==='false');
$('#sidebarBackdrop').onclick=()=>setMobileSidebarOpen(false);
function setSidebarSearchOpen(open){const panel=$('#sidebarSearchPanel'),input=$('#threadSearch');panel.hidden=!open;$('#sidebarSearchButton').setAttribute('aria-expanded',String(open));if(open){setMobileSidebarOpen(true);requestAnimationFrame(()=>input.focus());return}if(input.value){input.value='';desk.search()}}

$('#newTab').onclick=()=>setSidePanelView('launcher','New tab');$('#reviewTab').onclick=()=>openReviewPanel(state.activeReview);$('#utilityTab').onclick=()=>setSidePanelView($('#utilityTab').dataset.sidePanelTab,$('#utilityTab').textContent);$('#openSidePanelTab').onclick=()=>setSidePanelView('launcher','New tab');for(const action of document.querySelectorAll('[data-side-panel-action]'))action.onclick=()=>action.dataset.sidePanelAction==='review'?openReviewPanel():openUtilityPanel(action.dataset.sidePanelAction);$('#browserAddressForm').onsubmit=event=>{event.preventDefault();navigateBrowser($('#browserUrl').value)};$('#browserBack').onclick=()=>moveBrowserHistory(-1);$('#browserForward').onclick=()=>moveBrowserHistory(1);$('#browserRefresh').onclick=()=>browserState.index>=0&&navigateBrowser(browserState.history[browserState.index],{push:false});$('#bottomPanelTab').onclick=()=>setBottomPanelView();for(const action of document.querySelectorAll('[data-bottom-panel-action]'))action.onclick=()=>setBottomPanelView(action.dataset.bottomPanelAction);$('#reviewMode').onclick=()=>{reviewPreferences.mode=reviewPreferences.mode==='unified'?'split':'unified';saveReviewPreferences();renderChanges()};$('#reviewWrap').onclick=()=>{reviewPreferences.wrap=!reviewPreferences.wrap;saveReviewPreferences();renderChanges()};$('#reviewExpand').onclick=()=>{reviewPreferences.expanded=!reviewPreferences.expanded;saveReviewPreferences();renderChanges()};$('#reviewPatch').onclick=applyActiveReviewPatch;$('#composer').addEventListener('submit',submitPrompt);$('#prompt').addEventListener('input',handlePromptInput);$('#prompt').addEventListener('keydown',handlePromptKeydown);$('#threadSearch').addEventListener('input',()=>desk.search());$('#modelButton').addEventListener('click',toggleModelMenu);$('#modeButton').onclick=togglePermissionMenu;$('#confirmFullAccess').onclick=()=>{const action=pendingFullAccessAction;$('#fullAccessDialog').close();if(action==='enable')setPermissionVisibility('fullAccess',true);else setPermissionMode('full-access');pendingFullAccessAction='select'};$('#fullAccessDialog').addEventListener('close',()=>{pendingFullAccessAction='select';syncPermissionSettings()});$('#newTask').onclick=startNewTask;$('#projectButton').onclick=openFolderPicker;$('#composerProjectButton').onclick=openFolderPicker;$('#projectlessOption').onclick=useProjectless;$('#accountButton').onclick=e=>{e.stopPropagation();if(hasAccountMenu(state.account))toggleAccountMenu();else openSettings('general')};$('#folderGo').onclick=()=>loadFolders($('#folderPathInput').value);$('#folderPathInput').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();loadFolders(e.currentTarget.value)}};$('#folderUp').onclick=()=>folderBrowse.parent&&loadFolders(folderBrowse.parent);$('#folderConfirm').onclick=useSelectedFolder;$('#toggleSummaryPanel').onclick=()=>setSummaryPanelOpen($('#summaryPanel').hidden);$('#closeImageViewer').onclick=closeImageViewer;$('#imageViewerImage').onload=()=>{$('#imageViewerImage').hidden=false;$('#imageViewerError').hidden=true};$('#imageViewerImage').onerror=()=>{$('#imageViewerImage').hidden=true;$('#imageViewerError').hidden=false};$('#imageViewer').addEventListener('click',event=>{if(event.target===event.currentTarget)closeImageViewer()});$('#imageViewer').addEventListener('close',()=>{const image=$('#imageViewerImage');image.removeAttribute('src');if(imageViewerReturnFocus?.isConnected)imageViewerReturnFocus.focus();imageViewerReturnFocus=null});
$('#sidebarSearchButton').onclick=event=>{event.stopPropagation();setSidebarSearchOpen($('#sidebarSearchPanel').hidden)};$('#sidebarSearchClose').onclick=()=>setSidebarSearchOpen(false);$('#accountSettings').onclick=()=>openSettings('general-settings');$('#accountProfile').onclick=()=>openSettings('profile');$('#accountUsage').onclick=()=>openSettings('profile');$('#accountShortcuts').onclick=()=>openSettings('keyboard-shortcuts');for(const button of document.querySelectorAll('[data-settings-page]'))button.onclick=()=>{
  const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;
  if(mobile)dialog.dataset.mobilePage='true';
  setSettingsPage(button.dataset.settingsPage);
  if(mobile)dialog.querySelector('[data-settings-content]:not([hidden]) .settings-mobile-back')?.focus({preventScroll:true});
};$('#settingsAutoReviewToggle').onchange=event=>setPermissionVisibility('autoReview',event.currentTarget.checked);$('#settingsTaskNotifyToggle').onchange=event=>setTaskNotifyEnabled(event.currentTarget.checked);$('#settingsFullAccessToggle').onchange=event=>{if(!event.currentTarget.checked){setPermissionVisibility('fullAccess',false);return}event.currentTarget.checked=false;pendingFullAccessAction='enable';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal()};$('#accountLogout').onclick=async()=>{if(!confirm(t('Log out?')))return;try{await rpc('account/logout');toggleAccountMenu(false);await loadAccount(true)}catch(error){toast(error.message)}};$('#settingsDialog').addEventListener('cancel',event=>{event.preventDefault();closeSettings()});
$('#languageSelect').value=i18n.preference;
$('#languageSelect').onchange=event=>i18n.setPreference(event.currentTarget.value);
const settingsTheme=$('#settingsTheme');
settingsTheme.value=document.documentElement.dataset.theme||'lavender';
settingsTheme.onchange=()=>{
  document.documentElement.dataset.theme=settingsTheme.value;
  localStorage.setItem('lezi-theme',settingsTheme.value);
};
const interfaceScale=$('#interfaceScale');
const wideChat=$('#wideChat');
const interfaceScaleKey='lezi:interfaceScale';
const wideChatKey='lezi:wideChat';
const savedScale=localStorage.getItem(interfaceScaleKey);
interfaceScale.value=['1','1.1','1.25'].includes(savedScale)?savedScale:'1';
wideChat.checked=localStorage.getItem(wideChatKey)==='true';
function applyReadingPreferences(){
  document.documentElement.style.setProperty('--interface-scale',interfaceScale.value);
  document.documentElement.classList.toggle('wide-chat',wideChat.checked);
}
interfaceScale.onchange=()=>{
  stopHistoryAnchor();
  localStorage.setItem(interfaceScaleKey,interfaceScale.value);
  applyReadingPreferences();
};
wideChat.onchange=()=>{
  localStorage.setItem(wideChatKey,String(wideChat.checked));
  applyReadingPreferences();
};
applyReadingPreferences();
$('#threadPath').onclick=async event=>{
  const path=event.currentTarget.dataset.path;
  try{
    await navigator.clipboard.writeText(path);
    toast(t('Project path copied'));
  }catch{
    toast(t('Could not copy project path'));
  }
};
function refreshLocalizedRuntime(){
  document.querySelectorAll('.answer-meta').forEach(localizeAnswerMeta);
  renderSideTasks();
  if(!$('#artifactPanel').hidden)artifactMenu.render(true);
  $('#settingsConnection').textContent=t(settingsConnectionMessage);
  for(const [turnId,turn] of state.turns)if(turn.dataset.finished)syncCompletedActivity(turnId);
  $('#languageSelect').value=i18n.preference;
  $('#threadTitle').textContent=state.active?titleOf(state.active):t('New task');
  renderThreads();
  if(!folderBrowse.selected)$('#folderSelection').textContent=t('No folder selected');
  if(state.account)renderAccount(state.account);else for(const id of ['accountName','accountMenuName','settingsAccountName'])$(`#${id}`).textContent=t('Settings');
  syncPermissionControl();syncModelLabel();refreshComposerPlaceholder();renderContextUsage();renderChanges();
  syncComposerSubmitState();
  if(!$('#modelMenu').hidden)renderModelMenuMain();
  if($('#settingsDialog').open){const current=document.querySelector('[data-settings-page].active')?.dataset.settingsPage||settingsRoutePage()||'general-settings';setSettingsPage(current,{updateRoute:false});filterSettingsNavigation($('#settingsSearch').value)}
}
i18n.subscribe(refreshLocalizedRuntime);
i18n.subscribe(renderAccountUsage);
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible')scheduleAccountUsageRefresh();
});
refreshLocalizedRuntime();
$('#toggleSidePanel').onclick=()=>setSidePanelOpen($('#sidePanel').hidden);$('#toggleBottomPanel').onclick=()=>setBottomPanelOpen($('#bottomPanel').hidden);$('#closeBottomPanel').onclick=()=>setBottomPanelOpen(false);$('#closeSidePanel').onclick=()=>setSidePanelOpen(false);$('#closeSummaryPanel').onclick=()=>setSummaryPanelOpen(false);document.addEventListener('click',event=>{
  const target=event.target instanceof Element?event.target:null;
  const image=target?.closest('[data-image-src]');
  if(image){
    event.preventDefault();
    openImageViewer(image.dataset.imageSrc,image.dataset.imageTitle||image.querySelector('img')?.alt||'Image',image.dataset.imagePath||'');
    return;
  }
  const citation=target?.closest('a[data-file-reference]');
  const preview=target?.closest('a[data-file-preview]');
  if(preview){
    event.preventDefault();
    void openFilePreview(preview);
  }
  if(citation){
    event.preventDefault();
    dispatchEvent(new CustomEvent('codex-webui:file-reference',{detail:{
      path:citation.dataset.fileReference,
      lineStart:Number(citation.dataset.fileLineStart)||null,
      lineEnd:Number(citation.dataset.fileLineEnd)||null,
    }}));
  }
});
document.addEventListener('click',e=>{const path=e.composedPath();if(!path.includes($('#modelPicker')))closeModelMenu();if(!path.includes($('#permissionPicker')))closePermissionMenu();if(!path.includes($('#accountMenu'))&&!path.includes($('#accountButton')))toggleAccountMenu(false);if(!path.includes($('#sidebarSearchPanel'))&&!path.includes($('#sidebarSearchButton')))setSidebarSearchOpen(false)});document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible')return;scheduleThreadListRefresh(0);scheduleActiveThreadSync(0)});addEventListener('keydown',e=>{if($('#filePreview').open||e.target instanceof Element&&e.target.closest('.terminal-host'))return;if(e.key==='Escape'){if($('#imageViewer').open){e.preventDefault();closeImageViewer();return}if($('#folderDialog').open||$('#fullAccessDialog').open)return;if(e.defaultPrevented)return;if(!$('#sidebarSearchPanel').hidden){e.preventDefault();setSidebarSearchOpen(false);return}if($('#settingsDialog').open){e.preventDefault();closeSettings();return}if(document.body.classList.contains('mobile-sidebar-open')){e.preventDefault();setMobileSidebarOpen(false);return}closeModelMenu();closePermissionMenu();toggleAccountMenu(false);if(document.body.classList.contains('side-panel-open'))setSidePanelOpen(false);else if(document.body.classList.contains('summary-panel-open'))setSummaryPanelOpen(false)}if((e.metaKey||e.ctrlKey)&&e.key==='k'){e.preventDefault();startNewTask()}if((e.metaKey||e.ctrlKey)&&e.key==='j'){e.preventDefault();$('#toggleBottomPanel').click()}});addEventListener('resize',()=>{syncOverlayPanelMode();for(const terminalState of Object.values(terminalStates))requestAnimationFrame(()=>fitTerminal(terminalState))});
globalThis.__codexWebuiDebug={notify:onNotification,request:onServerRequest,state,browserState,navigateBrowser,renderChanges,renderAccount,renderHeader,refreshComposerPlaceholder,setProjectless,openImageViewer,openThread,loadInitial,startNewTask,openSettings,closeSettings,settingsRoutePage,selectedPermission,permissionThreadPolicy,permissionTurnPolicy,setPermissionMode,setPermissionProfiles,setPermissionVisibility,renderPermissionMenu,filterAppModels,renderModels,syncTurnSnapshot,recordTurnReview,scrollOpenedThreadToBottom};
function boot(){
  syncOverlayPanelMode();
  setStatus('connecting','Connecting to Codex');
  const savedProject=localStorage.getItem('codex-webui-project');
  syncPermissionControl();
  const config=JSON.parse(decodeURIComponent(document.querySelector('meta[name="webui-config"]').content));
  const bridge=globalThis.__webuiBridge;
  delete globalThis.__webuiBridge;
  state.config=config;
  $('#settingsClientVersion').textContent=config.clientVersion||'—';
  $('[data-side-panel-action=chromium]').hidden=!config.chromium;
  if(config.projectless||savedProject==='~')setProjectless();
  else setWorkspace(savedProject||config.defaultCwd||'.');
  refreshComposerPlaceholder();
  const initialSettingsPage=settingsRoutePage();
  if(initialSettingsPage)showSettings(initialSettingsPage,{updateRoute:false});
  connect(bridge);
}

const agentPanel=createAgentPanel({
  rpc,state,currentCwd:currentComposerCwd,threadPolicy:permissionThreadPolicy,
  turnPolicy:permissionTurnPolicy,openThread,openApproval:openAgentApproval,t,
});
const extra=controls({desk,rpc,openSettings,refreshThreadList,state,titleOf,startNewTask,renderThreads,renderHeader,deleteThread,currentComposerCwd,toast,openThread,closeSettings,i18n});
for(const button of document.querySelectorAll('[data-lx-schedule]'))button.onclick=()=>{setMobileSidebarOpen(false);openSettings('schedule')};
restoreComposerDraft();
boot();
