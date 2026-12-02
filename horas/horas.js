"use strict";
// Columbia / Fechamento de Horas
// Horas disponíveis: Aponta Fácil, exclusivamente via backend autenticado.
// Metas: leitura da planilha quando publicada para consulta; parâmetros locais verificados como fallback.
const BASE="https://columbia.consultoriarf.net";
const ME=BASE+"/producao/portal/me";
const APONTAMENTOS=BASE+"/custos_apontamento";
const DISPONIVEIS=BASE+"/horas_disponiveis";
const META_SHEET="https://docs.google.com/spreadsheets/d/1zUhza1A-dpdw2pnqXjKr_HAYHW0nEVi4QZFa_UMI_S8/gviz/tq?tqx=out:json&sheet=META_PRODUTIVIDADE";
const TOKEN_KEY="columbia_analista_token";
const HOURS_CACHE_KEY="columbia_horas_apontafacil_mensal_v6";
const CACHE_LIMIT=48;
function currentPeriod(){const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")}
function loadAvailableCache(){
 try{
  const saved=JSON.parse(localStorage.getItem(HOURS_CACHE_KEY)||"{}");
  if(!saved||saved.version!==6||!saved.months||typeof saved.months!=="object")return;
  const cutoff=new Date().getFullYear()-4;
  for(const [period,values] of Object.entries(saved.months)){
   if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(period)||Number(period.slice(0,4))<cutoff||!Array.isArray(values))continue;
   state.availabilityCache.set(period,values.filter(x=>x&&x.period===period
    &&Number.isFinite(Number(x.available))&&Number.isFinite(Number(x.normal))
    &&Number.isFinite(Number(x.extra))&&typeof x.employee==="string"));
  }
 }catch(_){}
}
function saveAvailableCache(){
 try{
  const months=Object.fromEntries([...state.availabilityCache.entries()].sort(([a],[b])=>b.localeCompare(a)).slice(0,CACHE_LIMIT));
  localStorage.setItem(HOURS_CACHE_KEY,JSON.stringify({version:6,months}));
 }catch(_){}
}
const now=new Date();
const state={rows:[],available:[],targets:[],loaded:false,loading:false,selected:"segmentos",sort:{},charts:{},issues:[],metaLive:false,availabilityLive:false,sourceData:null,availabilityCache:new Map(),availabilityFetchSeq:0,availabilityMode:"all",employeeAliases:new Map(),employeeNames:new Map(),nameMatchStats:{linked:0,ambiguous:0}};
const $=id=>document.getElementById(id);
const FILTERS=["yearFilter","monthFilter","segmentFilter","setorFilter","machineFilter","employeeFilter","serviceFilter"];
const filterValues=Object.fromEntries(FILTERS.map(id=>[id,new Set()]));
const FILTER_STORAGE_KEY="columbia_horas_filters_v2";
const FILTERS_COLLAPSED_KEY="columbia_horas_filters_collapsed_v1";
const HOURS_MODE_KEY="columbia_horas_modo_disponibilidade_v1";
function matches(r,skip=""){
 const accepts=(id,value)=>id===skip||filterValues[id].size===0||filterValues[id].has(value);
 return accepts("yearFilter",r.date.slice(0,4))
   &&accepts("monthFilter",r.date.slice(5,7))
   &&accepts("segmentFilter",r.segment)
   &&accepts("setorFilter",r.sector)
   &&accepts("machineFilter",r.machine)
   &&accepts("employeeFilter",idOf(r))
   &&accepts("serviceFilter",r.service);
}
const MONTHS=["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
function chartMonthLabel(period){
 const [year,month]=String(period).split("-");
 const monthName=MONTHS[Number(month)-1];
 return monthName?year+"/"+monthName.slice(0,3).toUpperCase():period;
}
const DEFAULT_METAS=[{periodo:"2026",prod_ruim:.6,prod_regular:.75,prod_bom:.8,prod_otimo:1,desp_ruim:1,desp_regular:.3,desp_bom:.05,desp_otimo:.02,para_ruim:1,para_regular:.4,para_bom:.2,para_otimo:.1}];
const num=(v)=>{if(v==null||v==="")return 0;if(typeof v==="number")return Number.isFinite(v)?v:0;let x=String(v).trim().replace(/\s/g,"").replace(/%$/,"");if(x.includes(",")&&x.includes("."))x=x.replace(/\./g,"").replace(",",".");else if(x.includes(","))x=x.replace(",",".");let n=Number(x);return Number.isFinite(n)?n:0};
const fmt=v=>Number.isFinite(v)?v.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2}):"—";
const percent=v=>Number.isFinite(v)?(v*100).toLocaleString("pt-BR",{maximumFractionDigits:1,minimumFractionDigits:1})+"%":"—";
const norm=s=>String(s??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-zA-Z0-9]/g,"").toLowerCase();
const clean=s=>String(s??"").trim();
const key=s=>norm(s);
function entry(r){const m={};for(const [k,v]of Object.entries(r||{}))m[key(k)]=v;return m}
function pick(m,keys){for(const k of keys){let v=m[key(k)];if(v!==undefined&&v!==null&&v!=="")return v}return null}
function nPick(m,k){let v=pick(m,k);return v==null?null:num(v)}
function escapeHtml(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function dateOf(v){
 if(v==null||v==="")return "";
 if(typeof v==="number"&&v>20000101&&v<21000101)return String(v).slice(0,4)+"-"+String(v).slice(4,6)+"-"+String(v).slice(6,8);
 const s=clean(v);let m;
 if((m=s.match(/^(\d{2})\/(\d{2})\/(\d{4})/)))return m[3]+"-"+m[2]+"-"+m[1];
 if((m=s.match(/^(\d{4})-(\d{2})-(\d{2})/)))return m[1]+"-"+m[2]+"-"+m[3];
 if((m=s.match(/^(\d{4})(\d{2})(\d{2})$/)))return m[1]+"-"+m[2]+"-"+m[3];
 return "";
}
function monthFromRecord(m){
 const raw=clean(pick(m,["ano_mes","anomes","mes_ano","competencia","periodo","mesano"]));
 let year=clean(pick(m,["ano","ano_referencia"])),month=clean(pick(m,["mes","mes_numero","mes_referencia"])),match;
 if((match=raw.match(/^(20\d{2})[-\/]?(0?[1-9]|1[0-2])(?:[-\/]\d{1,2})?$/))){year=match[1];month=match[2]}
 else if((match=raw.match(/^(0?[1-9]|1[0-2])[-\/](20\d{2})$/))){year=match[2];month=match[1]}
 const y=Number(year),mth=Number(month);
 return Number.isInteger(y)&&y>=2000&&y<=2100&&Number.isInteger(mth)&&mth>=1&&mth<=12
   ? String(y)+"-"+String(mth).padStart(2,"0")+"-01" : "";
}
function ymonth(r){return (r.date||"").slice(0,7)}
function code(v){return clean(v).replace(/^0+(?=\d)/,"").toUpperCase()}
// Matrícula Aponta Fácil e ID GRV não são equivalentes.
// Aponta Fácil pode trazer o nome completo, enquanto o CPS corta o nome em 40 caracteres.
// A identidade canônica permanece a do CPS e os nomes completos só viram aliases
// após reconciliação por prefixo longo, único e sem ambiguidades.
function idOf(r){
 const name=norm(r.employee);
 return name?"nome:"+(state.employeeAliases.get(name)||name):"codigo:"+code(r.employeeCode);
}
function employeeDisplayName(r){
 return state.employeeNames.get(idOf(r))||r.employee||r.employeeCode||"Sem identificação";
}
function reconcileEmployeeNames(){
 const grv=new Map(),aponta=new Map();
 for(const r of state.rows){const k=norm(r.employee);if(k&&!grv.has(k))grv.set(k,r.employee)}
 for(const r of state.available){const k=norm(r.employee);if(k&&!aponta.has(k))aponta.set(k,r.employee)}
 const aliases=new Map(),names=new Map(),candidates=[];
 let ambiguous=0;
 for(const [short,rawName] of grv){
  // CPS armazena até 40 caracteres. Aceita prefixos longos, próximos
  // do corte, inclusive quando a última palavra está incompleta.
  if(clean(rawName).length<38||short.length<30||aponta.has(short))continue;
  const fullMatches=[...aponta.keys()].filter(full=>full.length>short.length&&full.startsWith(short));
  if(fullMatches.length>1){ambiguous++;continue}
  if(fullMatches.length===1)candidates.push({short,full:fullMatches[0]});
 }
 const fromFull=new Map();
 for(const pair of candidates){
  if(!fromFull.has(pair.full))fromFull.set(pair.full,[]);
  fromFull.get(pair.full).push(pair.short);
 }
 let linked=0;
 for(const {short,full} of candidates){
  if(fromFull.get(full).length!==1){ambiguous++;continue}
  aliases.set(full,short);
  names.set("nome:"+short,aponta.get(full));
  linked++;
 }
 state.employeeAliases=aliases;
 state.employeeNames=names;
 state.nameMatchStats={linked,ambiguous};
}
async function getJson(url,{signal}={}){
 const token=localStorage.getItem(TOKEN_KEY);
 if(!token)throw new Error("Sessão não encontrada. Entre novamente no portal.");
 let res=await fetch(url,{headers:{Authorization:"Bearer "+token,Accept:"application/json"},cache:"no-store",signal});
 if(res.status===401)throw new Error("Sessão expirada. Faça login novamente no portal.");
 if(res.status===403)throw new Error("Usuário sem permissão para consultar estes dados.");
 if(!res.ok)throw new Error("Falha na API ("+res.status+"): "+url.split("/").pop());
 return await res.json();
}
function extractArray(data,labels=[]){
 if(Array.isArray(data))return data;
 for(const label of [...labels,"data","dados","registros","rows","results","items","apontamentos","produtos"]){
  const value=data?.[label];if(Array.isArray(value))return value;
  if(value&&typeof value==="object"){for(const nested of ["data","dados","registros","items","rows"])if(Array.isArray(value[nested]))return value[nested]}
 }
 return [];
}
function isStop(m){
 let classification=norm(pick(m,["tipo_apontamento","classificacao","tipo_servico","tipo_hora","natureza","tipo","descricao_tp_maquina","tp_maquina","status","situacao"]));
 return /(parad|setup|aguard|ocios|improdut|manutenc|interrup)/.test(classification);
}
function normalizeApontamento(r){
 const m=entry(r);
 const date=dateOf(pick(m,["data","data_apontamento","dt_apontamento","dt_inicio","data_inicio","dataaponta","dt_inicio_producao","data_aponta","dt_producao","data_lancamento","dt_data","dia","dataref","dt_ref","datahora","data_hora"]))||monthFromRecord(m);
 const employee=clean(pick(m,["funcionario","nome_funcionario","colaborador","operador","nome","nm_funcionario","funcionario_nome","nome_colaborador","responsavel","recurso_humano"]));
 const employeeCode=code(pick(m,["cod_funcionario","codigo_funcionario","cod_funcion","cod_operador","codigo_operador","id_funcionario","matricula","codigo","cod_colaborador"]));
 const segment=clean(pick(m,["seguimento","segmento","nome_segmento","grupo_maquina","centro_custo","centrocusto"]))||"Sem segmento";
  const sector=clean(pick(m,["setor","nome_setor","descricao_setor","departamento"]))||"Sem setor";
 const machine=clean(pick(m,["maquina","nome_maquina","recurso","equipamento","descricao_maquina","tp_maquina","maquina_nome"]))||"Não informado";
 const service=clean(pick(m,["servico","descricao_servico","tipo_servico","servico_nome","descricao","processo"]))||"Não informado";
 const explicitProd=nPick(m,["horas_produtivas","produtivas","hr_produtiva","horas_producao","horas_prod","tempo_produtivo","horas_produtiva"]);
 const explicitStop=nPick(m,["horas_paradas","paradas","horas_parada","hr_paradas","tempo_parada","horas_improdutivas","tempo_improdutivo"]);
 let total=nPick(m,["horas_apontadas","horas","horas_trabalhadas","qtd_horas","qtde_horas","quantidade_horas","total_horas","horas_realizadas","tempo_total","tempo","qtde","quantidade"]);
 let prod=explicitProd??0, stop=explicitStop??0;
 if(explicitProd===null && explicitStop===null && total!==null){if(isStop(m))stop=total;else prod=total}
 else if(total!==null && explicitProd===null && explicitStop!==null)prod=Math.max(0,total-stop);
 else if(total!==null && explicitStop===null && explicitProd!==null)stop=Math.max(0,total-prod);
 return {date,employee,employeeCode,segment,sector,machine,service,prod,stop,hoursTotal:total??(prod+stop),
  sourceType:clean(pick(m,["tipo_apontamento","tp_maquina","classificacao","tipo_hora"]))||"—",
  os:clean(pick(m,["os","cod_os","numero_os","ordem_servico"]))||"—",
  recognized:explicitProd!==null||explicitStop!==null||total!==null,
  raw:r
 };
}
function normalizeAvailable(r){
 const m=entry(r);
 const month=clean(pick(m,["mes_ano","mesano","mesref","periodo","competencia","ano_mes","anomes","mes"])) ;
 let y=clean(pick(m,["ano","ano_referencia"])),mo=clean(pick(m,["mes_numero","mes_referencia"]));
 if(/^\d{6}$/.test(month)){y=month.slice(0,4);mo=month.slice(4)}
 else if(/^\d{4}-\d{2}$/.test(month)){y=month.slice(0,4);mo=month.slice(5)}
 else if(/^\d{4}$/.test(month)&&!y)y=month;
 const date=dateOf(pick(m,["data","data_referencia","dt_referencia"]));
 if(date){y=y||date.slice(0,4);mo=mo||date.slice(5,7)}
 let normal=nPick(m,["horas_normais","normais","horas_normais_trabalhadas"]);
 let extra=nPick(m,["horas_extras","horas_extra","total_horas_extras","hr_extra","extra"]);
 let available=nPick(m,["horas_disponiveis","disponiveis","available","total_disponivel"]);
 const hasSplit=normal!==null||extra!==null;
 if(available===null&&hasSplit)available=(normal||0)+(extra||0);
 if(normal===null&&extra!==null&&available!==null)normal=Math.max(0,available-extra);
 if(extra===null&&normal!==null&&available!==null)extra=Math.max(0,available-normal);
 // Não inventar categorias se o backend não as informou.
 return {period:y&&mo?y+"-"+String(Number(mo)).padStart(2,"0"):"",
  employee:clean(pick(m,["nome","funcionario","colaborador","nome_funcionario"])),
  employeeCode:code(pick(m,["codigo","cod_funcionario","matricula","cod_colaborador","id_funcionario"])),
  available:Math.max(0,available??0),normal:hasSplit?Math.max(0,normal??0):null,
  extra:hasSplit?Math.max(0,extra??0):null,hasSplit,
  // O backend preserva o cargo CPS e a quebra real de eventos do Aponta Fácil.
  extra50:nPick(m,["horas_extras_50"]),
  extra100:nPick(m,["horas_extras_100"]),
  absences:nPick(m,["faltas_horas"]),
  delays:nPick(m,["atrasos_no_dia"]),
  night:nPick(m,["adicional_noturno"]),
  role:clean(pick(m,["cargo"])||""),
  hasEventDetails:["horas_extras_50","horas_extras_100","faltas_horas","atrasos_no_dia","adicional_noturno"].every(k=>Object.prototype.hasOwnProperty.call(m,key(k)))
 };
}
function normalizeMetas(rows){
 return rows.map(r=>{let m=entry(r);
 return {periodo:clean(pick(m,["periodo","ano"])),prod_ruim:num(pick(m,["prod_ruim"])),prod_regular:num(pick(m,["prod_regular"])),prod_bom:num(pick(m,["prod_bom"])),prod_otimo:num(pick(m,["prod_otimo"])),desp_ruim:num(pick(m,["desp_ruim"])),desp_regular:num(pick(m,["des_regular","desp_regular"])),desp_bom:num(pick(m,["desp_bom"])),desp_otimo:num(pick(m,["desp_otimo"])),para_ruim:num(pick(m,["para_ruim"])),para_regular:num(pick(m,["para_regular"])),para_bom:num(pick(m,["para_bom"])),para_otimo:num(pick(m,["para_otimo"]))}
 }).filter(x=>/^\d{4}$/.test(x.periodo))}
async function getMetas(){
 // Esta aba pode ser consultada pelo Google Visualization quando compartilhada para leitura.
 // Em planilhas privadas o navegador não recebe dados; usa último conjunto de metas conhecido (2026).
 try{
  const res=await fetch(META_SHEET,{cache:"no-store",signal:AbortSignal.timeout(8000)});
  if(!res.ok)throw Error("Google Sheets não acessível");
  const src=await res.text();
  const match=src.match(/google\.visualization\.Query\.setResponse\(([\s\S]*?)\);?\s*$/);
  if(!match)throw Error("Resposta inválida do Google Sheets");
  const parsed=JSON.parse(match[1]);
  const cols=parsed.table.cols.map(c=>c.label||c.id||"");
  const rows=(parsed.table.rows||[]).map(r=>Object.fromEntries(cols.map((c,i)=>[c,r.c?.[i]?.v??null])));
  const metas=normalizeMetas(rows);
  if(!metas.length)throw Error("Metas vazias");
  state.metaLive=true;return metas;
 }catch(_){state.metaLive=false;return DEFAULT_METAS}
}
function parseAvailableResponse(data){
 const rows=extractArray(data,["funcionarios","horas_disponiveis"]);
 if(rows.length)return rows.map(normalizeAvailable).filter(r=>r.period);
 return [];
}
function yearsInData(){
 return [...new Set([...state.rows.map(r=>r.date.slice(0,4)),...state.available.map(r=>r.period.slice(0,4))].filter(x=>/^\d{4}$/.test(x)))].sort((a,b)=>b.localeCompare(a))
}
function selected(){return Object.fromEntries(FILTERS.map(id=>[id,[...filterValues[id]]]));}
function selectedMonths(){
 const months=new Set(state.rows.map(ymonth).concat(state.available.map(r=>r.period)).filter(Boolean));
 return [...months].filter(m=>(!filterValues.yearFilter.size||filterValues.yearFilter.has(m.slice(0,4)))
  &&(!filterValues.monthFilter.size||filterValues.monthFilter.has(m.slice(5,7)))).sort();
}
function rowsFiltered(){return state.rows.filter(r=>matches(r))}
let initialYearSet=false;
function buildFilters(){
 if(!initialYearSet){
  initialYearSet=true;
  if(yearsInData().includes(String(now.getFullYear())))filterValues.yearFilter.add(String(now.getFullYear()));
 }
 renderAllFilters();
}
function valuesForFilter(id){
  // Opções disponíveis obedecem aos demais filtros; preserva selecionados sem dados.
  const rows=state.rows.filter(r=>matches(r,id));
  let options=[];
  if(id==="yearFilter")options=yearsInData().map(value=>({value,label:value}));
  else if(id==="monthFilter")options=MONTHS.map((label,i)=>({value:String(i+1).padStart(2,"0"),label}));
  else if(id==="employeeFilter"){
    const names=new Map();
    for(const r of rows)names.set(idOf(r),employeeDisplayName(r));
    options=[...names].map(([value,label])=>({value,label}));
  }else{
    const col={segmentFilter:"segment",setorFilter:"sector",machineFilter:"machine",serviceFilter:"service"}[id];
    options=[...new Set(rows.map(r=>r[col]).filter(Boolean))].map(value=>({value,label:value}));
  }
  const seen=new Set(options.map(x=>x.value));
  for(const value of filterValues[id])if(!seen.has(value)){
    const label=id==="employeeFilter"?(state.rows.find(r=>idOf(r)===value)?employeeDisplayName(state.rows.find(r=>idOf(r)===value)):value)
      :id==="monthFilter"?(MONTHS[Number(value)-1]||value):value;
    options.push({value,label});
  }
  return options.sort((a,b)=>id==="monthFilter"||id==="yearFilter"
    ?a.value.localeCompare(b.value):a.label.localeCompare(b.label,"pt-BR"));
}
function renderMultiFilter(id){
  const holder=$(id),menu=holder.querySelector(".multi-panel");
  if(!menu)return;
  const options=valuesForFilter(id),list=menu.querySelector(".multi-options");
  list.replaceChildren();
  const term=norm(menu.querySelector(".multi-search").value);
  let found=0;
  for(const choice of options){
    const label=document.createElement("label");label.className="multi-option";
    const checkbox=document.createElement("input");
    checkbox.type="checkbox";checkbox.value=choice.value;checkbox.checked=filterValues[id].has(choice.value);
    const span=document.createElement("span");span.textContent=choice.label;
    label.append(checkbox,span);
    label.hidden=!!term&&!norm(choice.label).includes(term);
    if(!label.hidden)found++;
    checkbox.addEventListener("change",()=>{
      if(checkbox.checked)filterValues[id].add(choice.value);
      else filterValues[id].delete(choice.value);
      onFilterChanged(id);
    });
    list.append(label);
  }
  menu.querySelector(".multi-empty").hidden=found>0;
  const selected=filterValues[id];
  const summary=selected.size===0?(id==="machineFilter"?"Todas":"Todos")
    :selected.size===1?(options.find(o=>selected.has(o.value))?.label||[...selected][0])
    :selected.size+" selecionados";
  const trigger=holder.querySelector(".multi-trigger");
  trigger.querySelector(".multi-summary").textContent=summary;
  trigger.title=selected.size?options.filter(x=>selected.has(x.value)).map(x=>x.label).join(", "):"Todos";
  trigger.classList.toggle("has-selection",selected.size>0);
}
function renderAllFilters(){FILTERS.forEach(renderMultiFilter)}
function closeMultiFilters(except=""){
  for(const id of FILTERS){
    if(id===except)continue;
    const h=$(id);
    h.querySelector(".multi-panel").hidden=true;
    h.querySelector(".multi-trigger").setAttribute("aria-expanded","false");
  }
}
function initMultiFilters(){
  FILTERS.forEach(id=>{
    const holder=$(id),trigger=holder.querySelector(".multi-trigger"),menu=holder.querySelector(".multi-panel");
    trigger.addEventListener("click",()=>{
      const opening=menu.hidden;
      closeMultiFilters(id);
      menu.hidden=!opening;
      trigger.setAttribute("aria-expanded",String(opening));
      if(opening)menu.querySelector(".multi-search").focus();
    });
    menu.querySelector(".multi-search").addEventListener("input",()=>renderMultiFilter(id));
    menu.querySelector(".multi-all").addEventListener("click",()=>{
      filterValues[id]=new Set(valuesForFilter(id).map(o=>o.value));
      onFilterChanged(id);
    });
    menu.querySelector(".multi-none").addEventListener("click",()=>{
      filterValues[id].clear();onFilterChanged(id);
    });
    renderMultiFilter(id);
  });
  document.addEventListener("pointerdown",e=>{
    if(!e.target.closest(".multi-filter"))closeMultiFilters();
  });
  document.addEventListener("keydown",e=>{if(e.key==="Escape")closeMultiFilters()});
}
function onFilterChanged(id){
  renderAllFilters();
  persist();
  renderAll();
  if(id==="yearFilter"||id==="monthFilter")void syncAvailability({refreshCurrent:false});
}
const sum=(rows,field)=>rows.reduce((s,r)=>s+(Number(r[field])||0),0);
function calculate(rows,availability){
 const prod=sum(rows,"prod"),stop=sum(rows,"stop");
 const available=sum(availability,"available");
 const waste=available-prod-stop;
 return {available,prod,stop,waste,pProd:available?prod/available:NaN,pStop:available?stop/available:NaN,pWaste:available?waste/available:NaN,pDisp:available>0?1:NaN};
}
// Rateio segue APONTAMENTOS[horas] conforme DAX original, inclusive linhas sem produtivas/paradas.
// Rateia a capacidade de cada funcionário proporcionalmente às horas apontadas
// em cada segmento/máquina. Evita multiplicar o mesmo total mensal em cada grupo.
function rateGroups(rows,dimension,available){
 let map=new Map(),usage=new Map();
 for(const r of rows){
  const group=r[dimension]||"Não informado",person=idOf(r),pk=r.date.slice(0,7)+"|"+person;
  let a=map.get(group);if(!a){a={name:group,available:0,prod:0,stop:0};map.set(group,a)}
  a.prod+=r.prod;a.stop+=r.stop;
  usage.set(pk,(usage.get(pk)||0)+r.hoursTotal);
 }
 const availMap=new Map();for(const a of available)availMap.set(a.period+"|"+idOf(a),(availMap.get(a.period+"|"+idOf(a))||0)+a.available);
 for(const r of rows){
  let a=map.get(r[dimension]||"Não informado"),pk=r.date.slice(0,7)+"|"+idOf(r),weight=r.hoursTotal,den=usage.get(pk)||0;
  if(den>0)a.available+=(availMap.get(pk)||0)*weight/den;
 }
 return [...map.values()].map(a=>({...a,...calculate([a],[a])})); // reuses available/prod/stop
}
function rateEmployee(rows,available){
 const groups=new Map();for(const r of rows){const k=idOf(r);let a=groups.get(k);if(!a){a={name:employeeDisplayName(r),employeeCode:r.employeeCode,prod:0,stop:0,available:0};groups.set(k,a)}a.prod+=r.prod;a.stop+=r.stop}
 let selectedByEmployee=new Set(rows.map(r=>r.date.slice(0,7)+"|"+idOf(r)));
 for(const a of available){if(!selectedByEmployee.has(a.period+"|"+idOf(a)))continue;const k=idOf(a),g=groups.get(k);if(g)g.available+=a.available}
 return [...groups.values()].map(g=>({...g,...calculate([g],[g])}));
}
function availabilityFor(rows){
 const months=new Set(selectedMonths());
 const employeeMonths=new Set(rows.map(r=>ymonth(r)+"|"+idOf(r)));
 const restricting=["segmentFilter","setorFilter","machineFilter","serviceFilter"]
  .some(id=>filterValues[id].size>0);
 if(!restricting)return state.available.filter(r=>months.has(r.period)
  &&employeeMonths.has(r.period+"|"+idOf(r)));
 const full=state.rows.filter(r=>months.has(ymonth(r))
  &&(!filterValues.employeeFilter.size||filterValues.employeeFilter.has(idOf(r))));
 const totals=new Map(),subset=new Map();
 for(const r of full){const k=ymonth(r)+"|"+idOf(r);totals.set(k,(totals.get(k)||0)+r.hoursTotal)}
 for(const r of rows){const k=ymonth(r)+"|"+idOf(r);subset.set(k,(subset.get(k)||0)+r.hoursTotal)}
 return state.available.filter(a=>months.has(a.period)).map(a=>{
  const weight=(subset.get(a.period+"|"+idOf(a))||0)/
    (totals.get(a.period+"|"+idOf(a))||Infinity);
  return {...a,available:a.available*weight,
    normal:a.normal===null?null:a.normal*weight,
    extra:a.extra===null?null:a.extra*weight};
 }).filter(a=>a.available>0);
}
// A API Aponta Fácil informa a divisão real da capacidade por funcionário/mês.
// O GRV entrega apontamentos agregados sem identificar quais foram em hora extra.
// Nas visões "sem"/"apenas" extra, o realizado é ESTIMADO proporcionalmente
// ao peso da capacidade normal/extra daquele funcionário em cada competência.
function applyAvailabilityMode(rows,availableFull){
 const mode=state.availabilityMode;
 if(mode==="all"||!state.availabilityLive)return {rows,available:availableFull,estimated:false,missing:false};
 const prop=mode==="normal"?"normal":"extra";
 const missing=availableFull.some(a=>a.hasSplit!==true||a.normal===null||a.extra===null);
 if(missing)return {rows,available:availableFull,estimated:false,missing:true};
 const weights=new Map();
 for(const a of state.available){
  const pk=a.period+"|"+idOf(a);
  const entry=weights.get(pk)||{available:0,normal:0,extra:0};
  entry.available+=a.available;
  entry.normal+=a.normal??0;
  entry.extra+=a.extra??0;
  weights.set(pk,entry);
 }
 const rowsWeighted=rows.map(r=>{
  const w=weights.get(ymonth(r)+"|"+idOf(r));
  const ratio=w?.available>0?w[prop]/w.available:0;
  return {...r,prod:r.prod*ratio,stop:r.stop*ratio,hoursTotal:r.hoursTotal*ratio};
 });
 const availableMode=availableFull.map(a=>({...a,available:a[prop]}));
 return {rows:rowsWeighted,available:availableMode,estimated:true,missing:false};
}
function columnDefs(){
 return [{k:"name",t:"Nome / Descrição"},{k:"available",t:"Disponíveis",num:true},{k:"pDisp",t:"% disponível",pct:true},{k:"prod",t:"Produtivas",num:true},{k:"pProd",t:"% produtiva",pct:true},{k:"stop",t:"Paradas",num:true},{k:"pStop",t:"% parada",pct:true},{k:"waste",t:"Desperdício",num:true},{k:"pWaste",t:"% desperdício",pct:true}]
}
function sortData(id,rows,defs){
 const s=state.sort[id]||{col:"prod",dir:-1};const d=defs.find(d=>d.k===s.col)||defs[0];
 rows.sort((a,b)=>{let av=a[d.k],bv=b[d.k];return (d.num||d.pct)?(Number.isFinite(av)?av:-Infinity)-(Number.isFinite(bv)?bv:-Infinity) < 0? -s.dir : (Number.isFinite(av)?av:-Infinity)-(Number.isFinite(bv)?bv:-Infinity)>0?s.dir:0 :String(av??"").localeCompare(String(bv??""),"pt-BR")*s.dir});
 return rows;
}
function renderTable(id,rows,defs,{total=true,limit=1000}={}){
 const table=$("table-"+id);let sorted=sortData(id,rows.slice(),defs);let body=sorted.slice(0,limit);
 const header="<thead><tr>"+defs.map(d=>'<th class="'+(d.num||d.pct?"num ":"")+'sortable" data-column="'+escapeHtml(d.k)+'">'+escapeHtml(d.t)+' '+(state.sort[id]?.col===d.k?(state.sort[id].dir>0?"↑":"↓"):"↕")+"</th>").join("")+"</tr></thead>";
 const formatCell=(r,d)=>{let v=r[d.k];let label=d.pct?percent(v):d.num?fmt(v):String(v??"—");
 return '<td class="'+(d.num||d.pct?"num ":"")+(d.k==="name"?"name":"")+'">'+(d.pct?'<span class="pct '+(!Number.isFinite(v)?"":(v>=.8?"high":v>=.5?"mid":"low"))+'">':"")+escapeHtml(label)+(d.pct?"</span>":"")+"</td>"};
 const trs=body.map(r=>"<tr>"+defs.map(d=>formatCell(r,d)).join("")+"</tr>").join("");
 let totals="";
 if(total&&rows.length&&defs.some(d=>d.k==="available")){
  const t={name:"TOTAL",...calculate([{prod:sum(rows,"prod"),stop:sum(rows,"stop")}],[{available:sum(rows,"available")}])};
  totals='<tr class="total">'+defs.map(d=>formatCell(t,d)).join("")+"</tr>";
 }
 table.innerHTML=header+"<tbody>"+(trs||'<tr><td colspan="'+defs.length+'">Sem registros para os filtros selecionados.</td></tr>')+totals+"</tbody>";
 table.querySelectorAll("th[data-column]").forEach(th=>th.addEventListener("click",()=>{const k=th.dataset.column;const previous=state.sort[id];state.sort[id]={col:k,dir:previous?.col===k?-previous.dir:(defs.find(d=>d.k===k)?.num?-1:1)};renderAll()}));
}
// Rótulos de dados desenhados no canvas: independem de plugins externos ou hover.
const alwaysVisibleValues={
 id:"columbiaVisibleValues",
 afterDatasetsDraw(chart,args,settings){
  const mode=settings.mode;if(!mode)return;
  const ctx=chart.ctx,area=chart.chartArea;
  const formatter=v=>Number(v).toLocaleString("pt-BR",{minimumFractionDigits:mode==="hours"?2:0,maximumFractionDigits:mode==="hours"?2:1})+(mode==="hours"?" h":"%");
  ctx.save();ctx.textAlign="center";ctx.textBaseline="middle";ctx.font="700 "+(chart.width<410?9:11)+"px Segoe UI, sans-serif";
  for(let i=0;i<chart.data.datasets.length;i++){
   if(!chart.isDatasetVisible(i))continue;
   const ds=chart.data.datasets[i],meta=chart.getDatasetMeta(i);
   for(let j=0;j<meta.data.length;j++){
    const v=ds.data[j]===null?NaN:Number(ds.data[j]);
    const isExtraLine=ds.type==="line"&&ds.yAxisID==="yExtra";
    if(!Number.isFinite(v)||(v<=0&&mode!=="hours"&&!isExtraLine))continue;
    const el=meta.data[j];let x,y,label,color="#fff";
    if(isExtraLine){
     // Mostra a quantidade de horas extras sobre o ponto, sem substituir
     // os percentuais já desenhados nas barras empilhadas.
     ctx.font="800 "+(chart.width<450?9:10)+"px Segoe UI, sans-serif";
     label=v.toLocaleString("pt-BR",{maximumFractionDigits:1})+" h";
     x=el.x;y=el.y-14;color="#6d28d9";
     if(y<area.top+9)y=el.y+14;
    }else if(mode==="donut"){
     const total=chart.data.datasets[0].data.reduce((a,b)=>a+(Number(b)>0?Number(b):0),0);
     if(!total)continue;
     label=formatter(v/total*100);
     const angle=(el.startAngle+el.endAngle)/2;
     const radius=v/total<.07?el.outerRadius+10:(el.outerRadius+el.innerRadius)/2;
     x=el.x+Math.cos(angle)*radius;y=el.y+Math.sin(angle)*radius;
     if(v/total<.07)color="#213650";
    }else if(mode==="hours"){
     label=formatter(v);x=el.x+6;y=el.y;color="#213650";
     ctx.textAlign="left";
     if(x+ctx.measureText(label).width>chart.width-5){ctx.textAlign="right";x=el.x-6;color="#172b40"}
    }else{
     label=formatter(v);x=el.x;y=(el.y+el.base)/2;
     if(Math.abs(el.y-el.base)<15){y=el.y-8;color="#223b58"}
    }
    if(!Number.isFinite(x)||!Number.isFinite(y))continue;
    if(isExtraLine){
     const half=ctx.measureText(label).width/2;
     x=Math.max(area.left+half+3,Math.min(area.right-half-3,x));
     y=Math.max(area.top+7,Math.min(area.bottom-6,y));
     ctx.fillStyle="rgba(255,255,255,0.94)";
     ctx.fillRect(x-half-3,y-8,half*2+6,16);
    }else{
     x=Math.max(area.left+4,Math.min(chart.width-10,x));
     y=Math.max(10,Math.min(chart.height-10,y));
    }
    ctx.shadowColor="rgba(0,0,0,0.22)";ctx.shadowBlur=color==="#fff"?2:0;
    ctx.fillStyle=color;ctx.fillText(label,x,y);
    ctx.shadowBlur=0;ctx.textAlign="center";
   }
  }
  ctx.restore();
 }
};
function chart(id,config){
 if(!window.Chart)return;
 state.charts[id]?.destroy();
 config.plugins=[...(config.plugins||[]),alwaysVisibleValues];
  state.charts[id]=new Chart($(id).getContext("2d"),config);
}
function charts(rows,available,groups,sectors){
 const groupMonth=new Map();
 for(const m of selectedMonths())groupMonth.set(m,{month:m,prod:0,stop:0,available:0,extra:0,extraValid:true,hasAvailability:false,people:new Set()});
 for(const a of available){
  const g=groupMonth.get(a.period);
  if(!g)continue;
  g.available+=a.available;
  g.hasAvailability=true;
  // Horas extras do Aponta Fácil, com o mesmo rateio funcionário/mês aplicado à capacidade.
  // Não mostrar zero inventado quando a API não devolveu a decomposição.
  if(a.hasSplit&&a.extra!==null&&Number.isFinite(a.extra))g.extra+=a.extra;
  else g.extraValid=false;
  if(a.available>0&&idOf(a))g.people.add(idOf(a));
 }
 for(const r of rows){let g=groupMonth.get(ymonth(r));if(g){g.prod+=r.prod;g.stop+=r.stop}}
 const data=[...groupMonth.values()];
 const colors={prod:"#059669",stop:"#f59e0b",waste:"#ef4444"};
 const extraSeries=data.map(d=>d.hasAvailability&&d.extraValid?d.extra:null);
 const hasExtraSeries=extraSeries.some(v=>v!==null);
 chart("monthlyChart",{type:"bar",data:{labels:data.map(d=>[chartMonthLabel(d.month),state.availabilityLive?d.people.size+" func.":"— func."]),datasets:[{label:"Produtivas",data:data.map(d=>d.available?d.prod/d.available*100:0),backgroundColor:colors.prod},{label:"Paradas",data:data.map(d=>d.available?d.stop/d.available*100:0),backgroundColor:colors.stop},{label:"Desperdício",data:data.map(d=>d.available?Math.max(0,d.available-d.prod-d.stop)/d.available*100:0),backgroundColor:colors.waste},
  ...(hasExtraSeries?[{type:"line",label:"Horas extras",data:extraSeries,
   yAxisID:"yExtra",borderColor:"#7c3aed",backgroundColor:"#7c3aed",borderWidth:2,
   tension:.28,pointRadius:3.5,pointHoverRadius:5,pointBackgroundColor:"#7c3aed",
   fill:false,spanGaps:false,order:-1}]:[])]},options:{responsive:true,maintainAspectRatio:false,interaction:{mode:"index",intersect:false},
  onClick(event,_active,plot){
   const area=plot.chartArea;
   if(!area||event.x<area.left||event.x>area.right||event.y<area.top||event.y>area.bottom)return;
   const hits=plot.getElementsAtEventForMode(event,"index",{intersect:false},true);
   if(!hits.length)return;
   const chosen=data[hits[0].index]?.month;
   if(!chosen)return;
   const [year,month]=chosen.split("-");
   const wasSelected=filterValues.yearFilter.size===1&&filterValues.yearFilter.has(year)
      &&filterValues.monthFilter.size===1&&filterValues.monthFilter.has(month);
   filterValues.yearFilter=new Set([year]);
   filterValues.monthFilter=wasSelected?new Set():new Set([month]);
   closeMultiFilters();
   onFilterChanged("monthFilter");
  },
  onHover(event,_active,plot){
   const area=plot.chartArea;
   plot.canvas.style.cursor=area&&event.x>=area.left&&event.x<=area.right&&event.y>=area.top&&event.y<=area.bottom?"pointer":"default";
  },
  plugins:{
   legend:{position:"bottom"},
   columbiaVisibleValues:{mode:"percent"},
   tooltip:{callbacks:{
    title(items){return chartMonthLabel(data[items[0]?.dataIndex]?.month||"");},
    label(context){
     const m=data[context.dataIndex];
     if(!m)return "";
     const hours=[m.prod,m.stop,Math.max(0,m.available-m.prod-m.stop)];
     if(context.dataset.label==="Horas extras")return "Horas extras: "+fmt(m.extra)+" h";
     return context.dataset.label+": "+fmt(hours[context.datasetIndex]??0)+" h";
    }
   }}
  },layout:{padding:{top:18}},scales:{
    x:{stacked:true},
    y:{stacked:true,title:{display:true,text:"% da capacidade"},suggestedMax:100},
    ...(hasExtraSeries?{yExtra:{type:"linear",position:"right",beginAtZero:true,
     title:{display:true,text:"Horas extras (h)",color:"#6d28d9"},
     ticks:{color:"#6d28d9",maxTicksLimit:5},grid:{drawOnChartArea:false}}}:{})
   }}});
 const result=calculate(rows,available);chart("mixChart",{type:"doughnut",data:{labels:["Produtivas","Paradas","Desperdício"],datasets:[{data:[result.prod,result.stop,Math.max(0,result.waste)],backgroundColor:[colors.prod,colors.stop,colors.waste],borderWidth:0}]},options:{responsive:true,maintainAspectRatio:false,cutout:"59%",layout:{padding:18},plugins:{legend:{position:"bottom"},columbiaVisibleValues:{mode:"donut"},tooltip:{callbacks:{
   label(context){return context.label+": "+fmt(context.parsed)+" h";}
  }}}}});
 const mainSectors=sectors.slice().sort((a,b)=>(b.prod+b.stop)-(a.prod+a.stop)).slice(0,12);
 const sectorWrap=$("sectorChart").parentElement;
 sectorWrap.style.height=Math.max(270,mainSectors.length*60+75)+"px";
 chart("sectorChart",{type:"bar",data:{
  labels:mainSectors.map(s=>s.name.length>35?s.name.slice(0,35)+"…":s.name),
  datasets:[
   {label:"Produtivas",data:mainSectors.map(s=>s.prod),backgroundColor:colors.prod},
   {label:"Paradas",data:mainSectors.map(s=>s.stop),backgroundColor:colors.stop},
   {label:"Desperdício",data:mainSectors.map(s=>Math.max(0,s.waste)),backgroundColor:colors.waste}
  ]
 },options:{
  indexAxis:"y",responsive:true,maintainAspectRatio:false,
  interaction:{mode:"index",intersect:false},
  plugins:{
   legend:{position:"bottom"},
   columbiaVisibleValues:{mode:"hours"},
   tooltip:{callbacks:{
    label(context){return context.dataset.label+": "+fmt(context.parsed.x)+" h";}
   }}
  },
  scales:{x:{title:{display:true,text:"Horas"},grace:"18%"},y:{ticks:{autoSkip:false}}},
  layout:{padding:{right:80}}
 }});

 const tops=groups.slice().sort((a,b)=>b.stop-a.stop).slice(0,12);
 chart("machineChart",{type:"bar",data:{labels:tops.map(t=>t.name.length>32?t.name.slice(0,32)+"…":t.name),datasets:[{label:"Horas de parada",data:tops.map(x=>x.stop),backgroundColor:colors.stop}]},options:{indexAxis:"y",responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},columbiaVisibleValues:{mode:"hours"}},layout:{padding:{right:75}}}});
}
function grade(value,kind,target){
 if(!Number.isFinite(value))return "Sem base";
 let configs=kind==="prod"?[["Ótimo",target.prod_otimo],["Bom",target.prod_bom],["Regular",target.prod_regular]]:kind==="stop"?[["Ótimo",target.para_otimo],["Bom",target.para_bom],["Regular",target.para_regular]]:[["Ótimo",target.desp_otimo],["Bom",target.desp_bom],["Regular",target.desp_regular]];
 if(kind==="prod"){for(const [label,x]of configs)if(value>=x-1e-9)return label}
 else{for(const [label,x]of configs)if(value<=x+1e-9)return label}
 return "Ruim";
}

function drawGauge(elementId,value,kind,target){
 const clamp=x=>Math.max(0,Math.min(1,Number(x)||0));
 const limits=(kind==="prod"
   ?[target.prod_ruim,target.prod_regular,target.prod_bom]
   :kind==="stop"
     ?[target.para_otimo,target.para_bom,target.para_regular]
     :[target.desp_otimo,target.desp_bom,target.desp_regular])
   .map(clamp).sort((a,b)=>a-b);
 const colors=kind==="prod"
   ?["#ef4444","#f59e0b","#22c55e","#2563eb"]
   :["#2563eb","#22c55e","#f59e0b","#ef4444"];
 const point=(fraction,radius=101)=>{
  const radians=(145+250*fraction)*Math.PI/180;
  return {x:160+radius*Math.cos(radians),y:139+radius*Math.sin(radians)};
 };
 const path=(from,to)=>{
  const p1=point(from),p2=point(to),large=(to-from)*250>180?1:0;
  return "M "+p1.x.toFixed(2)+" "+p1.y.toFixed(2)+" A 101 101 0 "+large+" 1 "+p2.x.toFixed(2)+" "+p2.y.toFixed(2);
 };
 const segments=[0,...limits,1];
 let arcs='<path d="'+path(0,1)+'" stroke="#e2e8f0" stroke-width="23" fill="none" stroke-linecap="butt"/>';
 for(let i=0;i<4;i++){
  const from=segments[i],to=segments[i+1];
  if(to>from+0.00001)arcs+='<path d="'+path(from,to)+'" stroke="'+colors[i]+'" stroke-width="23" fill="none" stroke-linecap="butt"/>';
 }
 for(const bound of limits){
  const a=point(bound,87),b=point(bound,115);
  arcs+='<line x1="'+a.x.toFixed(2)+'" y1="'+a.y.toFixed(2)+'" x2="'+b.x.toFixed(2)+'" y2="'+b.y.toFixed(2)+'" stroke="#fff" stroke-width="2.5"/>';
 }
 const tip=point(clamp(value),77);
 const needle=Number.isFinite(value)
  ?'<line x1="160" y1="139" x2="'+tip.x.toFixed(2)+'" y2="'+tip.y.toFixed(2)+'" stroke="#334155" stroke-width="4" stroke-linecap="round"/><circle cx="160" cy="139" r="9" fill="#fff" stroke="#334155" stroke-width="5"/>'
  :'<circle cx="160" cy="139" r="6" fill="#94a3b8"/>';
 $(elementId).innerHTML='<svg viewBox="0 0 320 231" aria-hidden="true">'+arcs+needle+
   '<text class="gauge-scale" x="34" y="211" text-anchor="middle">0%</text>'+
   '<text class="gauge-scale" x="286" y="211" text-anchor="middle">100%</text></svg>';
}
function showMetas(result){
 const ano=filterValues.yearFilter.size===1?[...filterValues.yearFilter][0]:String(now.getFullYear());
 const target=state.targets.find(m=>m.periodo===ano)||state.targets.at(-1);
 if(!target)return;
 for(const [name,value,kind] of [["Prod",result.pProd,"prod"],["Stop",result.pStop,"stop"],["Waste",result.pWaste,"waste"]]){
  $("target"+name).textContent=percent(value);
  const classification=grade(value,kind,target),status=$("status"+name);
  status.textContent=classification;status.className="grade "+norm(classification);
  drawGauge("gauge"+name,value,kind,target);
  const condition=kind==="prod"?"≥ "+percent(target.prod_regular):"≤ "+percent(kind==="stop"?target.para_otimo:target.desp_otimo);
  $("metaHint"+name).textContent="Referência da meta: "+condition;
 }
 const detail=[
  ["Produtividade","Mínimo para cada faixa",target.prod_ruim,target.prod_regular,target.prod_bom,target.prod_otimo],
  ["Paradas","Máximo para cada faixa",target.para_ruim,target.para_regular,target.para_bom,target.para_otimo],
  ["Desperdício","Máximo para cada faixa",target.desp_ruim,target.desp_regular,target.desp_bom,target.desp_otimo]
 ].map(r=>({name:r[0],regra:r[1],ruim:r[2],regular:r[3],bom:r[4],otimo:r[5]}));
 renderTable("metas",detail,[{k:"name",t:"Indicador"},{k:"regra",t:"Critério"},{k:"ruim",t:"Ruim",pct:true},{k:"regular",t:"Regular",pct:true},{k:"bom",t:"Bom",pct:true},{k:"otimo",t:"Ótimo",pct:true}],{total:false});
}
function renderDetails(rows){
 const input=norm($("detailSearch").value);
 const filtered=input?rows.filter(r=>[r.employee,employeeDisplayName(r),r.employeeCode,r.machine,r.segment,r.sector,r.service,r.os,r.sourceType,r.date].some(v=>norm(v).includes(input))):rows;
 const ds=filtered.map(r=>({date:r.date?r.date.slice(5,7)+"/"+r.date.slice(0,4):"—",name:employeeDisplayName(r),segment:r.segment,sector:r.sector,machine:r.machine,service:r.service,os:r.os,sourceType:r.sourceType,prod:r.prod,stop:r.stop}));
 renderTable("detalhamento",ds,[{k:"date",t:"Competência"},{k:"name",t:"Funcionário"},{k:"segment",t:"Segmento"},{k:"sector",t:"Setor"},{k:"machine",t:"Máquina"},{k:"service",t:"Serviço"},{k:"os",t:"OS"},{k:"sourceType",t:"Tipo"},{k:"prod",t:"Produtivas",num:true},{k:"stop",t:"Paradas",num:true}],{total:false,limit:1500});
 $("detailCount").textContent=filtered.length>1500? "Exibindo 1.500 de "+filtered.length+" registros. A exportação inclui todos.":filtered.length+" registros no detalhamento.";
 return ds;
}
// Aponta Fácil sem rateio por setor/máquina: só período e pessoa filtram os valores originais.
function rowsApontaFacilToExport(){
 const months=new Set(selectedMonths());
 return state.available.filter(a=>months.has(a.period)
  &&(!filterValues.employeeFilter.size||filterValues.employeeFilter.has(idOf(a))))
  .slice().sort((a,b)=>a.period.localeCompare(b.period)||String(a.employee).localeCompare(String(b.employee),"pt-BR"));
}
function exportApontaFacil(){
 if(!window.XLSX)return warning("Biblioteca Excel indisponível.","error");
 const periods=selectedMonths();
 if(periods.length>24)return warning("Selecione até 24 meses para exportar.");
 if(!periods.length||periods.some(p=>!state.availabilityCache.has(p)))
  return warning("Há meses ainda não carregados do Aponta Fácil. Aguarde a atualização ou reduza o período.");
 const records=rowsApontaFacilToExport();
 if(!records.length)return warning("Não há funcionários para exportar com estes filtros.");
 if(records.some(a=>!a.hasEventDetails))
  return warning("O backend ainda não disponibiliza os eventos detalhados. Aplique a atualização do servidor e recarregue a página.","error");
 const headers=["Competência","Código","Nome","Total de horas extras","Hora extra 50%","Hora extra 100%",
  "Falta (horas)","Atrasos no dia","Adicional noturno","Horas normais trabalhadas","Cargo","Disponíveis"];
 const v=x=>Number.isFinite(Number(x))?Number(x):0;
 const rows=records.map(r=>[r.period,String(r.employeeCode||""),String(r.employee||""),
  v(r.extra),v(r.extra50),v(r.extra100),v(r.absences),v(r.delays),v(r.night),v(r.normal),r.role||"",v(r.available)]);
 const cols=[3,4,5,6,7,8,9,11],total=headers.map(()=>"");
 total[2]="TOTAL";for(const i of cols)total[i]=Math.round(rows.reduce((s,r)=>s+r[i],0)*100)/100;
 const book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([headers,...rows,total]);
 sheet["!cols"]=[{wch:14},{wch:11},{wch:43},{wch:22},{wch:19},{wch:19},{wch:18},{wch:18},{wch:19},{wch:26},{wch:41},{wch:18}];
 sheet["!autofilter"]={ref:"A1:L"+(rows.length+1)};
 for(let i=1;i<=rows.length+1;i++)for(const j of cols){
  const cell=sheet[XLSX.utils.encode_cell({r:i,c:j})];if(cell&&cell.t==="n")cell.z="#,##0.00";
 }
 XLSX.utils.book_append_sheet(book,sheet,"Horas Aponta Fácil");
 const info=XLSX.utils.aoa_to_sheet([
  ["Fonte","Aponta Fácil, cargo complementado pela TFUNCION do CPS"],
  ["Período",periods.join(", ")],["Registros",records.length],
  ["Gerado em",new Date().toLocaleString("pt-BR")],
  ["Filtro","Ano, mês e funcionário. Segmento, setor, máquina e serviço são do GRV e não filtram este arquivo."],
  ["Cálculo","Disponíveis = horas normais + total de extras; extras 50%/100% já estão incluídas no total."],
  ["ÁREA FABRIL/ADM","Não disponibilizada pela integração, portanto não incluída."],
  ["Modo do cartão","Exportação sempre usa os totais originais, independentemente do botão Com/Sem extra."]
 ]);
 info["!cols"]=[{wch:22},{wch:110}];XLSX.utils.book_append_sheet(book,info,"Informações");
 const suffix=periods.length===1?periods[0]:new Date().toISOString().slice(0,10);
 XLSX.writeFile(book,"Columbia_ApontaFacil_Horas_"+suffix+".xlsx");
}
function renderAudit(){
 const months=new Set(selectedMonths());
 const grvKeys=new Set(state.rows.filter(r=>months.has(ymonth(r))).map(r=>ymonth(r)+"|"+idOf(r)));
 const all=state.available.filter(r=>months.has(r.period));
 const matched=all.filter(r=>grvKeys.has(r.period+"|"+idOf(r)));
 const missing=all.filter(r=>!grvKeys.has(r.period+"|"+idOf(r)));
 const rows=missing.map(r=>({name:r.employee||"Sem nome",code:r.employeeCode||"—",period:r.period,
  available:r.available,issue:"Sem correspondência de nome no GRV"}));
 const cols=[{k:"name",t:"Funcionário"},{k:"code",t:"Código Aponta Fácil"},
  {k:"period",t:"Competência"},{k:"available",t:"Horas disponíveis",num:true},
  {k:"issue",t:"Situação"}];
 $("auditSummary").textContent="Aponta Fácil: "+fmt(sum(all,"available"))+" h · "+
  "Com vínculo GRV: "+fmt(sum(matched,"available"))+" h · "+
  "Sem vínculo: "+fmt(sum(missing,"available"))+" h em "+missing.length+" registro(s)."+
  " · Nomes CPS truncados conciliados: "+state.nameMatchStats.linked+
  (state.nameMatchStats.ambiguous?" · Prefixos ambíguos (sem vínculo): "+state.nameMatchStats.ambiguous:"");
 renderTable("auditoria",rows,cols,{total:false,limit:400});
 return rows;
}
function renderAll(){
 const rawRows=rowsFiltered();
 const availableFull=availabilityFor(rawRows);
 const view=applyAvailabilityMode(rawRows,availableFull);
 const rows=view.rows,available=view.available,r=calculate(rows,available);
 const hasSplit=availableFull.every(a=>a.hasSplit===true&&a.normal!==null&&a.extra!==null);
 $("kpiAvailable").textContent=state.availabilityLive?fmt(r.available):"—";
 $("kpiNormal").textContent=state.availabilityLive&&hasSplit?fmt(sum(availableFull,"normal")):"—";
 $("kpiExtra").textContent=state.availabilityLive&&hasSplit?fmt(sum(availableFull,"extra")):"—";
 $("kpiProd").textContent=fmt(r.prod);
 $("kpiStop").textContent=fmt(r.stop);
 $("kpiWaste").textContent=state.availabilityLive?fmt(r.waste):"—";
 // O mesmo funcionário aparece apenas uma vez no card anual.
 const includedEmployees=new Set(available.filter(a=>a.available>0&&idOf(a)).map(idOf));
 $("kpiEmployees").textContent=state.availabilityLive?includedEmployees.size.toLocaleString("pt-BR"):"—";
 $("hintEmployees").textContent=state.availabilityLive?"Pessoas distintas com GRV + Aponta Fácil":"Aguardando conciliação com Aponta Fácil";
 $("hintProd").textContent=state.availabilityLive?percent(r.pProd)+" das horas disponíveis":"Apontamentos GRV";
 $("hintStop").textContent=state.availabilityLive?percent(r.pStop)+" das horas disponíveis":"Apontamentos GRV";
 $("hintWaste").textContent=state.availabilityLive?percent(r.pWaste)+" das horas disponíveis":"Aguardando Aponta Fácil";
 $("hintAvailable").textContent=view.missing
  ?"Divisão normal/extra indisponível para parte dos dados."
  :view.estimated?"Realizado estimado proporcionalmente."
  :state.availabilityLive?"Aponta Fácil · rateado por funcionário":"Aguardando Aponta Fácil";
 const years=[...filterValues.yearFilter],months=[...filterValues.monthFilter];
 $("periodLabel").textContent=months.length===1&&years.length===1
  ?MONTHS[Number(months[0])-1]+"/"+years[0]
  :years.length===1?(months.length?months.length+" meses / "+years[0]:"Ano "+years[0])
  :"Período selecionado";
 $("rowCounter").textContent=rawRows.length.toLocaleString("pt-BR")+" apontamentos";
 const groups=rateGroups(rows,"segment",available),sectors=rateGroups(rows,"sector",available),machines=rateGroups(rows,"machine",available),employees=rateEmployee(rows,available);
 const cols=columnDefs();
 renderTable("segmentos",groups,cols);
 renderTable("setores",sectors,cols);
 renderTable("maquinas",machines,cols);
 renderTable("funcionarios",employees,cols);
 showMetas({...r,pProd:state.availabilityLive?r.pProd:NaN,pStop:state.availabilityLive?r.pStop:NaN,pWaste:state.availabilityLive?r.pWaste:NaN});
 // Detalhamento preserva as horas efetivamente apontadas no GRV.
 const details=renderDetails(rawRows);
 const audit=renderAudit();
 state.exports={segmentos:groups,setores:sectors,maquinas:machines,funcionarios:employees,auditoria:audit,metas:state.targets,detalhamento:details};
 charts(rows,available,machines,sectors);
 const missing=rawRows.filter(x=>!x.recognized);
 const monthsForAudit=new Set(selectedMonths());
 const grvForAudit=state.rows.filter(x=>monthsForAudit.has(ymonth(x)));
 const keysForAudit=new Set(grvForAudit.map(idOf));
 const capacityForAudit=state.available.filter(x=>monthsForAudit.has(x.period));
 const unmatchedForAudit=capacityForAudit.filter(x=>!keysForAudit.has(idOf(x)));
 const unmatchedHours=sum(unmatchedForAudit,"available");
 const note=state.availabilityLive
  ?"Conciliação Aponta Fácil × GRV por nome completo: "+unmatchedForAudit.length+" registros de funcionários sem apontamento GRV neste período, totalizando "+fmt(unmatchedHours)+" h não rateadas. Esses registros precisam ser conferidos com o Power BI."
  :"Aguardando dados para conciliação dos funcionários entre Aponta Fácil e GRV.";
 const modeNote=view.estimated?" Modos sem extra/apenas extra: horas produtivas e paradas são estimativas proporcionais por funcionário/mês, pois o GRV não separa os apontamentos por jornada.":"";
 $("qualityNote").textContent=(missing.length?"Atenção: "+missing.length+" apontamentos sem campo de horas reconhecido. ":"")+note+modeNote;
 $("sourceStatus").className="status "+(state.availabilityLive?"ok":"warn");
 $("sourceStatus").textContent="GRV "+(rawRows.length?"conectado":"sem registros")+" · Aponta Fácil "+(state.availabilityLive?"conectado":"pendente")+" · Metas "+(state.metaLive?"online":"referência 2026");
}
function warning(text,kind="warn"){
 const div=document.createElement("div");div.className="alert "+(kind==="error"?"error":"");
 div.textContent=text;$("alertArea").appendChild(div);
}
function persist(){
 try{localStorage.setItem(FILTER_STORAGE_KEY,JSON.stringify(selected()))}catch(_){}
}
function restore(){
 try{
  const saved=JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY)||"{}");
  // Ano inteiro na abertura: ano atual + todos os meses; preserva as outras seleções.
  for(const id of FILTERS){
   if(id==="yearFilter"||id==="monthFilter")continue;
   if(Array.isArray(saved[id]))filterValues[id]=new Set(saved[id].filter(x=>typeof x==="string"));
  }
 }catch(_){}
}
function restorePending(){renderAllFilters()}
async function syncAvailability({refreshCurrent=false}={}){
 if(!state.loaded)return;
 const sequence=++state.availabilityFetchSeq;
 const months=selectedMonths().slice(-24);
 const current=currentPeriod();
 function rebuild(){
  if(sequence!==state.availabilityFetchSeq)return;
  const cached=months.filter(p=>state.availabilityCache.has(p));
  state.available=cached.flatMap(p=>state.availabilityCache.get(p)||[]);
  // Reconciliar ANTES de qualquer filtro, rateio, KPI ou auditoria.
  reconcileEmployeeNames();
  renderAllFilters();
  state.availabilityLive=!!months.length&&cached.length===months.length&&state.available.length>0;
  renderAll();
  return cached.length;
 }
 const ready=rebuild();
 if(!months.length)return;
 const pending=months.filter(p=>!state.availabilityCache.has(p)||(refreshCurrent&&p===current));
 if(!pending.length){
  $("sourceStatus").textContent="GRV conectado · Aponta Fácil em cache ("+ready+" meses) · Metas "+(state.metaLive?"online":"referência 2026");
  return;
 }
 let cursor=0,failed=[];
 $("sourceStatus").textContent="GRV conectado · Cache "+ready+"/"+months.length+" meses · Atualizando "+pending.length+" mês(es)...";
 async function worker(){
  while(cursor<pending.length){
   const period=pending[cursor++];
   if(sequence!==state.availabilityFetchSeq)return;
   const [ano,mes]=period.split("-");
   try{
    const payload=await getJson(DISPONIVEIS+"?ano="+ano+"&mes="+Number(mes));
    if(sequence!==state.availabilityFetchSeq)return;
    state.availabilityCache.set(period,parseAvailableResponse(payload));
    saveAvailableCache();
   }catch(e){
    if(sequence!==state.availabilityFetchSeq)return;
    failed.push(period);
    if(!state.availabilityCache.has(period))warning("Aponta Fácil: "+period+": "+e.message);
   }
   if(sequence!==state.availabilityFetchSeq)return;
   const completed=months.filter(p=>state.availabilityCache.has(p)).length;
   $("sourceStatus").textContent="GRV conectado · Aponta Fácil "+completed+"/"+months.length+" meses em cache · Metas "+(state.metaLive?"online":"referência 2026");
  }
 }
 await Promise.all(Array.from({length:Math.min(2,pending.length)},()=>worker()));
 if(sequence!==state.availabilityFetchSeq)return;
 const completed=rebuild();
 if(failed.length)warning("Não foi possível atualizar "+failed.length+" mês(es). Dados do cache preservados quando disponíveis.");
 $("sourceStatus").textContent="GRV conectado · Aponta Fácil "+completed+"/"+months.length+" meses "+(failed.length?"(parcial)":"(cache atualizado)")+" · Metas "+(state.metaLive?"online":"referência 2026");
}
async function load(){
 if(state.loading)return;state.loading=true;$("refreshBtn").disabled=true;$("alertArea").replaceChildren();
 $("sourceStatus").textContent="Atualizando fontes...";
 try{
  const [data,metas]=await Promise.all([getJson(APONTAMENTOS),getMetas()]);
  const orig=extractArray(data,["apontamentos","dados_apontamentos","custos_apontamento"]);
  state.rows=orig.map(normalizeApontamento);
  state.targets=metas;
  if(!orig.length)warning("A API custos_apontamento não retornou registros. Confira se esse endpoint exige parâmetros ou retorna outra estrutura.");
  if(orig.length&&!state.rows.some(r=>r.recognized))warning("A API retornou registros, mas os campos de horas não foram reconhecidos. É necessário conferir o JSON real antes de usar os indicadores.", "error");
  if(orig.length&&!state.rows.some(r=>r.date))warning("A API não retornou data em formato reconhecido; os filtros mensais não funcionarão corretamente.","error");
  if(!state.metaLive)warning("Metas: planilha não está acessível diretamente pelo navegador. Usando a referência de 2026 lida da planilha. Alterações futuras precisam de publicação/integração da planilha.");
  // Exibe os dados GRV imediatamente. Consulta o Aponta Fácil somente para o período selecionado.
  state.available=[];state.availabilityLive=false;
  state.employeeAliases=new Map();state.employeeNames=new Map();
  state.nameMatchStats={linked:0,ambiguous:0};
  state.loaded=true;
  buildFilters();restorePending();renderAll();
  $("updatedAt").textContent="Atualizado "+new Date().toLocaleString("pt-BR");
  void syncAvailability({refreshCurrent:true});
 }catch(e){warning(e.message,"error");$("sourceStatus").textContent="Falha na atualização";}
 finally{state.loading=false;$("refreshBtn").disabled=false}
}
async function boot(){
 const token=localStorage.getItem(TOKEN_KEY);
 if(!token)return location.replace("../login.html");
 try{
  const me=await getJson(ME);
  if(!(me.u_horas===true||Number(me.u_horas??me.U_HORAS??me.permissoes?.u_horas)===1)){
   $("accessGate").innerHTML='<strong>Acesso não autorizado</strong><p>Seu cadastro não possui CSENHA.U_HORAS = 1.</p><a href="../">Voltar ao portal</a>';
   return;
  }
  $("userName").textContent=me.usuario||localStorage.getItem("columbia_analista_usuario")||"Usuário";
  $("accessGate").hidden=true;$("app").hidden=false;
  loadAvailableCache();restore();init();await load();
 }catch(e){$("accessGate").innerHTML='<strong>Não foi possível validar o acesso</strong><p>'+escapeHtml(e.message)+'</p><a href="../login.html">Entrar novamente</a>'}
}
function setFiltersCollapsed(collapsed){
 const button=$("toggleFilters");
 $("filtersBody").hidden=collapsed;
 button.setAttribute("aria-expanded",String(!collapsed));
 $("toggleFiltersText").textContent=collapsed?"Mostrar filtros":"Recolher filtros";
 $("toggleFiltersIcon").textContent=collapsed?"▾":"▴";
 if(collapsed)closeMultiFilters();
 try{localStorage.setItem(FILTERS_COLLAPSED_KEY,collapsed?"1":"0")}catch(_){}
}
function initCollapsibleFilters(){
 let collapsed=false;
 try{collapsed=localStorage.getItem(FILTERS_COLLAPSED_KEY)==="1"}catch(_){}
 setFiltersCollapsed(collapsed);
 $("toggleFilters").addEventListener("click",()=>setFiltersCollapsed(!$("filtersBody").hidden?true:false));
}
function setHoursMode(mode){
 if(!["all","normal","extra"].includes(mode))mode="all";
 state.availabilityMode=mode;
 document.querySelectorAll("[data-hours-mode]").forEach(button=>{
  button.setAttribute("aria-pressed",String(button.dataset.hoursMode===mode));
 });
 try{localStorage.setItem(HOURS_MODE_KEY,mode)}catch(_){}
 if(state.loaded)renderAll();
}
function initHoursMode(){
 let saved="all";
 try{saved=localStorage.getItem(HOURS_MODE_KEY)||"all"}catch(_){}
 setHoursMode(saved);
 document.querySelectorAll("[data-hours-mode]").forEach(button=>
  button.addEventListener("click",()=>setHoursMode(button.dataset.hoursMode)));
}
function init(){
 initMultiFilters();
 initHoursMode();
 initCollapsibleFilters();
 $("refreshBtn").addEventListener("click",load);
 $("clearFilters").addEventListener("click",()=>{
  FILTERS.forEach(id=>filterValues[id].clear());
  filterValues.yearFilter.add(String(new Date().getFullYear()));
  try{localStorage.removeItem(FILTER_STORAGE_KEY);localStorage.removeItem("columbia_horas_filters")}catch(_){}
  closeMultiFilters();renderAllFilters();renderAll();
  void syncAvailability({refreshCurrent:false});
 });
 $("detailSearch").addEventListener("input",renderAll);
 document.querySelectorAll("[data-export-aponta]").forEach(btn=>btn.addEventListener("click",exportApontaFacil));
 document.querySelectorAll(".tab").forEach(btn=>btn.addEventListener("click",()=>{
  state.selected=btn.dataset.view;document.querySelectorAll(".tab").forEach(t=>{t.classList.toggle("active",t===btn);t.setAttribute("aria-selected",t===btn?"true":"false")});
  document.querySelectorAll(".view").forEach(v=>v.hidden=v.id!=="view-"+state.selected);
  renderAll();
 }));
 document.querySelectorAll("[data-export]").forEach(btn=>btn.addEventListener("click",()=>{
  if(!window.XLSX)return warning("Biblioteca de exportação Excel indisponível.");
  const source=state.exports?.[btn.dataset.export]||[];let book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(source),btn.dataset.export.slice(0,31));
  XLSX.writeFile(book,"Columbia_Horas_"+btn.dataset.export+"_"+new Date().toISOString().slice(0,10)+".xlsx");
 }));
}

document.addEventListener("DOMContentLoaded",boot);