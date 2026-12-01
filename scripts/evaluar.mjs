// Evaluación: ¿qué forma de combinar los modelos acierta más en Dolores, Soriano?
// Compara, con validación "como en la vida real" (solo se usa información anterior al pronóstico),
// varios métodos de combinación contra la lluvia observada (ERA5) de los últimos ~6 meses.
import { writeFileSync } from 'node:fs';

const LAT=-33.53,LON=-58.217,TZ='America/Montevideo';
const MODELS={gfs:'gfs_seamless',ecmwf:'ecmwf_ifs025',icon:'icon_seamless',gem:'gem_seamless',aifs:'ecmwf_aifs025_single',aigfs:'ncep_aigfs025',ukmo:'ukmo_seamless',arpege:'meteofrance_seamless',jma:'jma_seamless',cma:'cma_grapes_global'};
const LEADS=[1,2,3,4,5,6,7];
const isNum=v=>typeof v==='number'&&isFinite(v);const sum=a=>a.reduce((s,v)=>s+v,0);const mean=a=>a.length?sum(a)/a.length:null;
const median=a=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y);const m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2};
const isoDay=d=>d.toISOString().slice(0,10);const addDays=(s,n)=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return isoDay(d)};
async function J(url){for(let i=0;i<4;i++){try{const r=await fetch(url,{headers:{'User-Agent':'pronostico-dolores/1.0'}});const j=await r.json();if(j.error)throw new Error(j.reason);return j}catch(e){if(i===3)throw e;await new Promise(s=>setTimeout(s,6000))}}}

const today=isoDay(new Date(Date.now()-3*3600e3));
const END=addDays(today,-6), START=addDays(END,-250);
const out={generado:new Date().toISOString(),ventana:{desde:START,hasta:END},grilla:{},obs:{},metodos:{},modelos:{},temp:{}};

// 1) Punto de grilla que usa cada modelo para Dolores
for(const [id,m] of Object.entries(MODELS)){
  try{const j=await J(`https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&timezone=${TZ}&models=${m}&daily=precipitation_sum&forecast_days=1`);
    const dkm=Math.hypot((j.latitude-LAT)*111.2,(j.longitude-LON)*111.2*Math.cos(LAT*Math.PI/180));
    out.grilla[id]={lat:+j.latitude.toFixed(3),lon:+j.longitude.toFixed(3),elev:j.elevation,km_al_pueblo:+dkm.toFixed(1)}}catch(e){out.grilla[id]={error:e.message}}
}

// 2) Lluvia observada: ERA5, ERA5-Land y la mejor combinación de Open-Meteo
const obs={};
for(const src of ['era5','era5_land','best_match']){
  try{const a=await J(`https://archive-api.open-meteo.com/v1/archive?latitude=${LAT}&longitude=${LON}&timezone=${TZ}&models=${src}&start_date=${START}&end_date=${END}&daily=precipitation_sum,temperature_2m_max`);
    obs[src]={};a.daily.time.forEach((t,i)=>{obs[src][t]={p:a.daily.precipitation_sum[i],t:a.daily.temperature_2m_max[i]}});
    const ps=a.daily.precipitation_sum.filter(isNum);out.obs[src]={dias:ps.length,total_mm:+sum(ps).toFixed(0),dias_lluvia_1mm:ps.filter(v=>v>=1).length,dias_5mm:ps.filter(v=>v>=5).length,lat:a.latitude,lon:a.longitude,elev:a.elevation}}catch(e){out.obs[src]={error:e.message}}
}
const O=obs.era5;const days=Object.keys(O).filter(d=>isNum(O[d].p)).sort();

// 3) Pronósticos pasados de cada modelo, por anticipación
const F={}; // F[id][lead][day]={p,t}
for(const [id,m] of Object.entries(MODELS)){
  F[id]={};
  const vars=[];LEADS.forEach(l=>vars.push('precipitation_previous_day'+l,'temperature_2m_previous_day'+l));
  try{const r=await J(`https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&timezone=${TZ}&models=${m}&start_date=${START}&end_date=${END}&hourly=${vars.join(',')}`);
    const h=r.hourly;
    for(const l of LEADS){const P=h['precipitation_previous_day'+l]||[],T=h['temperature_2m_previous_day'+l]||[];const dd={};
      h.time.forEach((t,i)=>{const k=t.slice(0,10);const X=dd[k]||(dd[k]={p:[],t:[]});if(isNum(P[i]))X.p.push(P[i]);if(isNum(T[i]))X.t.push(T[i])});
      F[id][l]={};for(const [k,X] of Object.entries(dd)){F[id][l][k]={p:X.p.length>=24?sum(X.p):null,t:X.t.length>=20?Math.max(...X.t):null}}}
  }catch(e){out.modelos[id]={error:e.message}}
}

// 4) Métodos de combinación, evaluados día por día con entrenamiento solo en el pasado disponible
const TRAIN=60, LAG=6, TRAIN_L=120; // ERA5 llega con ~6 días de demora
function stats(id,l,from,to){ // MAE, sesgo y puntaje de lluvia del modelo en [from,to]
  let n=0,ae=0,so=0,sf=0,hit=0,pod=0,podN=0,mm=0;
  for(const d of days){if(d<from||d>to)continue;const f=F[id][l]&&F[id][l][d];if(!f||!isNum(f.p))continue;const o=O[d].p;
    n++;ae+=Math.abs(f.p-o);so+=o;sf+=f.p;if((f.p>=1)===(o>=1))hit++;if(o>=5){podN++;if(f.p>=1)pod++}if(Math.abs(f.p-o)<=Math.max(2,0.3*o))mm++}
  if(n<20)return null;
  const score=podN?(100*hit/n+100*mm/n+100*pod/podN)/3:(100*hit/n+100*mm/n)/2;
  return {n,mae:ae/n,bias:sf>0?Math.min(2,Math.max(0.5,so/sf)):1,score}}
const METHODS=['promedio_simple','mediana','actual_puntaje3','inv_error2','sesgo_corregido_promedio','sesgo_corregido_inv_error2','mejor_modelo','promedio_recortado','puntaje6','puntaje3_recortado','top3','aifs_solo','puntaje3_120d','puntaje3_120d_recortado','inv_error4_120d','sesgo_parcial_puntaje3_120d','mezcla_aifs33','mezcla_aifs50','mezcla_aifs50_recortado','mezcla_aifs33_recortado'];
const res={};for(const l of LEADS){res[l]={};for(const k of METHODS)res[l][k]=[]}
const perModel={};for(const id in MODELS){perModel[id]={};for(const l of LEADS)perModel[id][l]=[]}
const testDays=days.filter(d=>d>=addDays(START,TRAIN_L+LAG+8));
for(const l of LEADS){
  for(const d of testDays){
    const o=O[d].p;const to=addDays(d,-(l+LAG)),from=addDays(to,-TRAIN);
    const ent=[];
    const fromL=addDays(to,-TRAIN_L);
    for(const id in MODELS){const f=F[id][l]&&F[id][l][d];if(!f||!isNum(f.p))continue;const s=stats(id,l,from,to),sL=stats(id,l,fromL,to);ent.push({id,v:f.p,s,sL});perModel[id][l].push([f.p,o])}
    if(ent.length<3)continue;
    const ok=ent.filter(e=>e.s),okL=ent.filter(e=>e.sL);
    const trimW=(arr,wf,vf)=>{if(arr.length<5)return arr.length?wv(arr,wf,vf):mean(v);const s2=[...arr].sort((a,b)=>vf(a)-vf(b)).slice(1,-1);return wv(s2,wf,vf)};
    const wv=(arr,wf,vf=e=>e.v)=>{let a=0,w=0;arr.forEach(e=>{const k=wf(e);a+=k*vf(e);w+=k});return w?a/w:null};
    const v=ent.map(e=>e.v);const srt=[...v].sort((a,b)=>a-b);
    const P={
      promedio_simple:mean(v),
      mediana:median(v),
      actual_puntaje3:ok.length?wv(ok,e=>Math.pow(e.s.score/100,3)):mean(v),
      inv_error2:ok.length?wv(ok,e=>1/Math.pow(e.s.mae+0.3,2)):mean(v),
      sesgo_corregido_promedio:ok.length?mean(ok.map(e=>e.v*e.s.bias)):mean(v),
      sesgo_corregido_inv_error2:ok.length?wv(ok,e=>1/Math.pow(e.s.mae+0.3,2),e=>e.v*e.s.bias):mean(v),
      mejor_modelo:ok.length?ok.reduce((b,e)=>e.s.mae<b.s.mae?e:b).v:mean(v),
      promedio_recortado:srt.length>=5?mean(srt.slice(1,-1)):mean(v),
      puntaje6:ok.length?wv(ok,e=>Math.pow(e.s.score/100,6)):mean(v),
      puntaje3_recortado:trimW(ok,e=>Math.pow(e.s.score/100,3),e=>e.v),
      top3:ok.length>=3?mean([...ok].sort((a,b)=>a.s.mae-b.s.mae).slice(0,3).map(e=>e.v)):mean(v),
      aifs_solo:(ent.find(e=>e.id==='aifs')||{v:mean(v)}).v,
      puntaje3_120d:okL.length?wv(okL,e=>Math.pow(e.sL.score/100,3)):mean(v),
      puntaje3_120d_recortado:trimW(okL,e=>Math.pow(e.sL.score/100,3),e=>e.v),
      inv_error4_120d:okL.length?wv(okL,e=>1/Math.pow(e.sL.mae+0.3,4)):mean(v),
      mezcla_aifs33:null,mezcla_aifs50:null,mezcla_aifs50_recortado:null,mezcla_aifs33_recortado:null,
      sesgo_parcial_puntaje3_120d:okL.length?wv(okL,e=>Math.pow(e.sL.score/100,3),e=>e.v*Math.sqrt(e.sL.bias)):mean(v)};
    {const a=ent.find(e=>e.id==='aifs');const base=P.actual_puntaje3,tr=P.puntaje3_recortado;
     P.mezcla_aifs33=a?0.33*a.v+0.67*base:base;P.mezcla_aifs50=a?0.5*a.v+0.5*base:base;
     P.mezcla_aifs50_recortado=a?0.5*a.v+0.5*tr:tr;P.mezcla_aifs33_recortado=a?0.33*a.v+0.67*tr:tr;}
    for(const k of METHODS)res[l][k].push([P[k],o]);
  }
}
function metrics(pairs){if(!pairs.length)return null;let ae=0,se=0,hit=0,podN=0,pod=0,fa=0,faN=0,fc5=0,fc5ok=0,so=0,sf=0;
  for(const [f,o] of pairs){ae+=Math.abs(f-o);se+=(f-o)**2;so+=o;sf+=f;if((f>=1)===(o>=1))hit++;if(o>=5){podN++;if(f>=2.5)pod++}if(o<1){faN++;if(f>=2.5)fa++}if(f>=5){fc5++;if(o>=2.5)fc5ok++}}
  const n=pairs.length;return {dias:n,error_medio_mm:+(ae/n).toFixed(2),rmse:+Math.sqrt(se/n).toFixed(2),acierta_si_llueve_o_no:+(100*hit/n).toFixed(1),detecta_lluvias_5mm:podN?+(100*pod/podN).toFixed(1):null,falsas_alarmas:faN?+(100*fa/faN).toFixed(1):null,cuando_dice_5mm_llueve:fc5?+(100*fc5ok/fc5).toFixed(1):null,total_pronosticado_vs_real:so?+(sf/so).toFixed(2):null}}
for(const l of LEADS){out.metodos[l]={};for(const k of METHODS)out.metodos[l][k]=metrics(res[l][k])}
for(const id in MODELS){out.modelos[id]=out.modelos[id]||{};for(const l of [1,3,5,7])out.modelos[id][l]=metrics(perModel[id][l])}

// 5) Temperatura máxima: promedio simple vs corregido por sesgo
for(const l of [1,3,5,7]){const a=[],b=[];
  for(const d of testDays){const o=O[d].t;if(!isNum(o))continue;const to=addDays(d,-(l+LAG)),from=addDays(to,-TRAIN);const raw=[],cor=[];
    for(const id in MODELS){const f=F[id][l]&&F[id][l][d];if(!f||!isNum(f.t))continue;raw.push(f.t);
      let bs=0,n=0;for(const x of days){if(x<from||x>to)continue;const g=F[id][l][x];if(g&&isNum(g.t)&&isNum(O[x].t)){bs+=O[x].t-g.t;n++}}cor.push(f.t+(n>=20?bs/n:0))}
    if(raw.length>=3){a.push(Math.abs(mean(raw)-o));b.push(Math.abs(mean(cor)-o))}}
  out.temp[l]={dias:a.length,error_promedio_simple:+mean(a).toFixed(2),error_corregido_sesgo:+mean(b).toFixed(2)}}

writeFileSync('evaluacion.json',JSON.stringify(out,null,1));
console.log(JSON.stringify({grilla:out.grilla,obs:out.obs,metodos3:out.metodos[3]},null,1));
