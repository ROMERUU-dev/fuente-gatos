'use strict';
// Página de la fuente: lee del receptor (Cloudflare) y le manda órdenes. Funciona igual
// en el navegador que instalada como app; los avisos llegan por Web Push (sw.js).

const API = window.FUENTE_API || '';
const $ = id => document.getElementById(id);
const COLORES = ['#e08e45', '#8e7cc3', '#3a9d8f', '#d1495b'];
const SIN_GATO = '#a39a90';
const ICONO_AVISO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>';
const ICONO_CAMARA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

let token = localStorage.getItem('fuente_token');
let E = leerGuardado('fuente_estado');   // último /v1/estado
let EV = leerGuardado('fuente_eventos') || [];  // eventos de los últimos 8 días
let H = null;                            // historial del rango elegido
let rango = 1;
let fotoPara = null;
const fotos = new Map();                 // id -> { t, url }
let instalar = null;

function leerGuardado(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function guardar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* lleno */ } }

async function api(ruta, op = {}) {
  const h = { ...(op.headers || {}) };
  if (token) h.Authorization = 'Bearer ' + token;
  let body = op.body;
  if (op.json !== undefined) { body = JSON.stringify(op.json); h['Content-Type'] = 'application/json'; }
  const res = await fetch(API + ruta, { method: op.method || (body !== undefined ? 'POST' : 'GET'), headers: h, body });
  if (res.status === 401 && ruta !== '/v1/entrar') { salirLocal(); throw new Error('Tu sesión se cerró; vuelve a entrar.'); }
  if (op.crudo) return res;
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || `El receptor contestó ${res.status}`);
  return d;
}

// ---------------------------------------------------------------- tiempo y formato

const ahora = () => Date.now() / 1000;
function inicioDia(desplazamiento = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + desplazamiento);
  return d.getTime() / 1000;
}
const hora = t => new Date(t * 1000).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });
function hace(t) {
  const s = Math.max(0, ahora() - t);
  if (s < 60) return 'hace un momento';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400 && t >= inicioDia(0)) return `hace ${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`.replace(/ 0 min$/, '');
  if (t >= inicioDia(-1)) return `ayer a las ${hora(t)}`;
  const d = Math.round(s / 86400);
  return `hace ${d} días`;
}
function duracion(s) {
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} días`;
}
const ml = v => `${Math.round(v)} mL`;
const litros = v => (v / 1000).toFixed(2);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

function colorDe(id) {
  if (!E || !id) return SIN_GATO;
  const i = E.gatos.findIndex(g => g.id === id);
  return i >= 0 ? COLORES[i % COLORES.length] : SIN_GATO;
}
function nombreDe(id) {
  const g = E && E.gatos.find(x => x.id === id);
  return g ? g.nombre : 'Sin collar';
}

// ---------------------------------------------------------------- sesión

function mostrar(app) {
  $('app').hidden = !app;
  $('entrar').hidden = app;
}

function salirLocal() {
  token = null;
  localStorage.removeItem('fuente_token');
  localStorage.removeItem('fuente_estado');
  localStorage.removeItem('fuente_eventos');
  mostrar(false);
}

$('f_entrar').addEventListener('submit', async ev => {
  ev.preventDefault();
  $('entrar_err').textContent = '';
  const b = ev.submitter;
  if (b) b.disabled = true;
  try {
    const ua = navigator.userAgent;
    const nombre = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : 'Navegador';
    const r = await api('/v1/entrar', { json: { clave: $('clave').value, nombre } });
    token = r.token;
    localStorage.setItem('fuente_token', token);
    $('clave').value = '';
    arrancar();
  } catch (e) {
    $('entrar_err').textContent = e.message === 'Failed to fetch' ? 'No hay conexión con el receptor.' : e.message;
  } finally {
    if (b) b.disabled = false;
  }
});

$('b_salir').addEventListener('click', async () => {
  try { await quitarPush(); await api('/v1/salir', { method: 'POST' }); } catch { /* ya no importa */ }
  salirLocal();
});

// ---------------------------------------------------------------- carga

// Eventos de la última semana (para las barras de cada gato) o del rango de la gráfica, lo que sea más.
const desdeEventos = () => Math.floor(Math.min(inicioDia(-7), ahora() - rango * 86400));

let ultimaLenta = 0;
async function actualizar(forzar = false) {
  try {
    E = await api('/v1/estado');
    guardar('fuente_estado', E);
    const lenta = forzar || Date.now() - ultimaLenta > 60000;
    if (lenta) {
      ultimaLenta = Date.now();
      const [ev, h] = await Promise.all([
        api(`/v1/bebidas?desde=${desdeEventos()}`),
        api(`/v1/historial?desde=${Math.floor(ahora() - rango * 86400)}`),
      ]);
      EV = ev.eventos;
      H = h;
      guardar('fuente_eventos', EV);
    }
    sinRed = false;
  } catch (e) {
    sinRed = true;
    console.warn(e);
  }
  pintar();
}
let sinRed = false;

function pintar() {
  if (!E) return;
  pintarConexion();
  pintarAvisos();
  pintarTanque();
  pintarGatos();
  pintarHoy();
  pintarBomba();
  pintarPie();
  pintarGrafica();
}

// ---------------------------------------------------------------- partes

function pintarConexion() {
  const c = $('conexion');
  c.className = 'conexion';
  if (sinRed) { c.classList.add('mal'); $('conexion_txt').textContent = 'Sin internet: datos de la última vez'; return; }
  if (!E.visto) { $('conexion_txt').textContent = 'La fuente todavía no ha reportado'; return; }
  const edad = ahora() - E.visto;
  if (edad < 150) {
    c.classList.add('ok');
    $('conexion_txt').textContent = 'Fuente en línea';
  } else {
    c.classList.add('mal');
    $('conexion_txt').textContent = `Sin noticias de la fuente desde hace ${duracion(edad)}`;
  }
}

function pintarAvisos() {
  $('avisos').innerHTML = E.avisos.map(a => {
    const grave = a.clave === 'silencio' || /seco|fuera/i.test(a.texto);
    return `<div class="aviso${grave ? ' grave' : ''}">${ICONO_AVISO}<div>${esc(a.texto)}<small>Desde ${hace(a.desde)}</small></div></div>`;
  }).join('');
}

function pintarTanque() {
  const r = E.reporte;
  if (!r) { $('litros').textContent = '—'; $('nivel_sub').textContent = 'Esperando el primer reporte de la fuente.'; return; }
  const cap = r.cap || 3000;
  // Contando bebidas (celdas con deriva): el nivel es una cuenta, no una medida.
  const contando = r.celdas === 1;
  $('litros').textContent = r.nivel === null ? '—' : (contando ? '≈' : '') + litros(r.nivel);
  const f = r.nivel === null ? 0 : Math.max(0, Math.min(1.04, r.nivel / cap));
  $('agua_g').style.transform = `translateY(${142 - f * 134 - 3}px)`;
  let sub = `de ${litros(cap)} L`;
  if (r.fuera) sub = 'El tanque está fuera de la base';
  else if (r.nivel === null) sub = contando ? 'Falta decirle cuánta agua tiene: toca «La llené»' : 'Sin nivel: rellénala a ojo';
  else if (contando) sub += ' · contando lo que beben';
  else if (r.conf !== null && r.conf < 3) sub += ' · lectura dudosa';
  $('nivel_sub').textContent = sub;
  const avisando = (E.ordenes || []).some(o => o.tipo === 'nivel');
  $('b_llene').hidden = !contando;
  $('b_llene').disabled = avisando;
  $('b_llene').textContent = avisando ? 'Avisándole a la fuente…' : 'La llené';
  const b = r.bomba || {};
  $('bomba_linea').className = 'bomba-linea' + (b.on ? ' on' : '');
  const razon = b.razon || '';
  $('bomba_txt').textContent = b.on ? 'Bomba prendida'
    : /^apagada/.test(razon) ? 'Bomba ' + razon : `Bomba apagada${razon ? ': ' + razon : ''}`;
}

function statsGatos() {
  const dias = [...Array(7)].map((_, i) => inicioDia(i - 6));
  const primero = EV.length ? EV[0].t : ahora();
  return E.gatos.map((g, i) => {
    const porDia = dias.map(() => 0);
    let hoyMl = 0, hoyN = 0;
    for (const e of EV) {
      if (e.tipo !== 'bebida' || !e.fiable || e.gato !== g.id || e.t < dias[0]) continue;
      let d = 6;
      while (d > 0 && e.t < dias[d]) d--;
      porDia[d] += e.ml;
      if (d === 6) { hoyMl += e.ml; hoyN++; }
    }
    // Promedio de los días completos (antes de hoy) desde que hay datos.
    const conDatos = porDia.slice(0, 6).filter((_, d) => dias[d] + 86400 > primero);
    const promedio = conDatos.length ? conDatos.reduce((a, b) => a + b, 0) / conDatos.length : null;
    return { ...g, color: COLORES[i % COLORES.length], porDia, dias, hoyMl, hoyN, promedio };
  });
}

function pintarGatos() {
  const cont = $('gatos');
  if (!E.gatos.length) {
    cont.innerHTML = '<div class="tarjeta"><p class="sub">No hay gatos registrados en la fuente. Se dan de alta con su collar desde la página local de la fuente.</p></div>';
    return;
  }
  const letras = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
  cont.innerHTML = statsGatos().map(g => {
    const max = Math.max(60, ...g.porDia);
    const barras = g.porDia.map((v, d) => {
      const dia = new Date(g.dias[d] * 1000).getDay();
      return `<div class="barra-dia${d === 6 ? ' hoy' : ''}" title="${Math.round(v)} mL"><i style="height:${Math.round((v / max) * 44) + 3}px"></i><span>${d === 6 ? 'hoy' : letras[dia]}</span></div>`;
    }).join('');
    const cerca = g.visto && ahora() - g.visto < 90 ? '<span class="cerca">en la fuente</span>' : '';
    const ultima = g.ultima ? `Bebió ${hace(g.ultima)}` : 'Todavía no hay bebidas suyas registradas';
    const prom = g.promedio !== null ? ` · suele tomar ${ml(g.promedio)} al día` : '';
    const foto = fotos.get(g.id);
    const cara = foto && foto.t === g.foto_t ? `<img src="${foto.url}" alt="">` : `<span class="inicial">${esc(g.nombre.slice(0, 1).toUpperCase())}</span>`;
    return `<article class="gato" style="--color:${g.color}">
      <button class="foto" data-id="${esc(g.id)}" aria-label="Cambiar la foto de ${esc(g.nombre)}">${cara}<span class="camara">${ICONO_CAMARA}</span></button>
      <div>
        <h3>${esc(g.nombre)} ${cerca}</h3>
        <p class="hoy"><b>${ml(g.hoyMl)}</b> hoy${g.hoyN ? ` en ${g.hoyN} ${g.hoyN === 1 ? 'vez' : 'veces'}` : ''}</p>
        <p class="sub">${ultima}${prom}</p>
      </div>
      <div class="barras" aria-label="Lo que bebió los últimos 7 días">${barras}</div>
    </article>`;
  }).join('');
  cont.querySelectorAll('.foto').forEach(b => b.addEventListener('click', () => { fotoPara = b.dataset.id; $('foto_in').click(); }));
  cargarFotos();
}

async function cargarFotos() {
  for (const g of E.gatos) {
    if (!g.foto_t) continue;
    const f = fotos.get(g.id);
    if (f && f.t === g.foto_t) continue;
    try {
      const res = await api(`/v1/gatos/${g.id}/foto?v=${g.foto_t}`, { crudo: true });
      if (!res.ok) continue;
      if (f) URL.revokeObjectURL(f.url);
      fotos.set(g.id, { t: g.foto_t, url: URL.createObjectURL(await res.blob()) });
      pintarGatos();
      return;  // pintarGatos vuelve a llamar para la siguiente
    } catch { /* sin foto por ahora */ }
  }
}

$('foto_in').addEventListener('change', async () => {
  const archivo = $('foto_in').files[0];
  $('foto_in').value = '';
  if (!archivo || !fotoPara) return;
  const boton = document.querySelector(`.foto[data-id="${fotoPara}"]`);
  if (boton) boton.classList.add('subiendo');
  try {
    const img = await createImageBitmap(archivo);
    const lado = Math.min(img.width, img.height);
    const c = document.createElement('canvas');
    c.width = c.height = 480;
    c.getContext('2d').drawImage(img, (img.width - lado) / 2, (img.height - lado) / 2, lado, lado, 0, 0, 480, 480);
    let blob = await new Promise(r => c.toBlob(r, 'image/webp', 0.85));
    if (!blob || blob.type !== 'image/webp') blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    await api(`/v1/gatos/${fotoPara}/foto`, { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type } });
    await actualizar();
  } catch (e) {
    alert('No se pudo subir la foto: ' + e.message);
  } finally {
    if (boton) boton.classList.remove('subiendo');
  }
});

function pintarHoy() {
  const hoy0 = inicioDia(0);
  const hoy = EV.filter(e => e.t >= hoy0).sort((a, b) => b.t - a.t);
  const beb = hoy.filter(e => e.tipo === 'bebida' && e.fiable);
  const total = beb.reduce((a, e) => a + e.ml, 0);
  if (!hoy.length) { $('bebidas').innerHTML = '<li class="vacia">Todavía nadie ha bebido hoy.</li>'; return; }
  const filas = hoy.slice(0, 40).map(e => {
    if (e.tipo === 'relleno')
      return `<li><span class="punto" style="background:${css('--agua-2')}"></span><span class="quien">Rellenaste el tanque</span><span class="ml">+${ml(e.ml)}</span><span class="hora">${hora(e.t)}</span></li>`;
    const dud = e.fiable ? '' : ' dudosa';
    return `<li class="${dud}"><span class="punto" style="background:${colorDe(e.gato)}"></span><span class="quien">${esc(nombreDe(e.gato))}${e.fiable ? '' : ' <small>(lectura dudosa)</small>'}</span><span class="ml">${ml(e.ml)}</span><span class="hora">${hora(e.t)}</span></li>`;
  });
  $('bebidas').innerHTML = `<li class="resumen">${beb.length} ${beb.length === 1 ? 'bebida' : 'bebidas'}, ${ml(total)} en total</li>` + filas.join('');
}

function pintarBomba() {
  const r = E.reporte;
  const b = (r && r.bomba) || {};
  const pend = E.ordenes.find(o => o.tipo === 'bomba');
  $('modos').innerHTML = E.modos.map((m, i) => {
    const cl = [i === b.modo && !pend ? 'activo' : '', pend && pend.modo === i ? 'pendiente' : ''].join(' ').trim();
    return `<button data-m="${i}" class="${cl}">${esc(m)}</button>`;
  }).join('');
  $('modos').querySelectorAll('button').forEach(x => x.addEventListener('click', () => ordenar({ tipo: 'bomba', modo: Number(x.dataset.m) })));
  const pausa = b.pausa_s > 0;
  $('b_pausa').hidden = pausa;
  $('b_reanudar').hidden = !pausa;
  const pendientes = E.ordenes.length;
  $('orden_txt').textContent = pendientes
    ? 'Se lo mando a la fuente; le llega en menos de un minuto.'
    : pausa ? `En pausa; vuelve sola en ${Math.ceil(b.pausa_s / 60)} min.` : '';
}

async function ordenar(o) {
  try {
    await api('/v1/orden', { json: o });
    await actualizar();
  } catch (e) { alert(e.message); }
}
$('b_pausa').addEventListener('click', () => ordenar({ tipo: 'pausa', min: 30 }));
$('b_reanudar').addEventListener('click', () => ordenar({ tipo: 'reanudar' }));
$('b_llene').addEventListener('click', () => {
  const cap = (E.reporte && E.reporte.cap) || 3000;
  if (confirm(`¿La llenaste hasta ${litros(cap)} L?`)) ordenar({ tipo: 'nivel' });
});

function pintarPie() {
  const r = E.reporte;
  const partes = [];
  if (r) {
    if (r.v) partes.push(`Firmware ${r.v}`);
    if (r.rssi) partes.push(`WiFi ${r.rssi} dBm`);
    if (r.filtro_dias !== null && r.filtro_dias !== undefined) partes.push(`filtro cambiado hace ${r.filtro_dias} ${r.filtro_dias === 1 ? 'día' : 'días'}`);
  }
  if (E.visto) partes.push(`último reporte ${hace(E.visto)}`);
  $('pie_txt').textContent = partes.join(' · ');
  const h = $('horas');
  if (document.activeElement !== h) h.value = E.ajustes.horas_sin_beber;
  $('av_bebidas').checked = !!E.ajustes.avisar_bebidas;
}

$('av_bebidas').addEventListener('change', async () => {
  try { await api('/v1/ajustes', { json: { avisar_bebidas: $('av_bebidas').checked } }); await actualizar(); }
  catch (e) { alert(e.message); }
});

$('horas').addEventListener('change', async () => {
  const v = Math.max(0, Math.min(72, Math.round(Number($('horas').value) || 0)));
  try { await api('/v1/ajustes', { json: { horas_sin_beber: v } }); await actualizar(); } catch (e) { alert(e.message); }
});

// ---------------------------------------------------------------- gráfica

let cursor = null;
function pintarGrafica() {
  const cv = $('grafica');
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, Ht = cv.clientHeight;
  if (!W) return;
  cv.width = W * dpr; cv.height = Ht * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, Ht);
  const texto = css('--suave'), borde = css('--borde'), agua = css('--agua-2'), agua1 = css('--agua-1');
  g.font = '12px ui-rounded, system-ui, sans-serif';
  if (!H || !H.t.length) {
    g.fillStyle = texto;
    g.fillText('Todavía no hay historial en este rango.', 8, 30);
    $('leyenda').innerHTML = '';
    return;
  }
  const izq = 34, der = 6, arriba = 10, abajo = 40;  // abajo: horas + franja de bebidas
  const cap = (E.reporte && E.reporte.cap) || 3000;
  const maxY = Math.max(cap, ...H.nivel.filter(v => v !== null)) * 1.05;
  const x = t => izq + ((t - H.desde) / (H.hasta - H.desde)) * (W - izq - der);
  const y = v => arriba + (1 - v / maxY) * (Ht - arriba - abajo);

  // Rejilla por litro.
  g.strokeStyle = borde; g.fillStyle = texto; g.lineWidth = 1; g.textAlign = 'right';
  for (let l = 0; l <= maxY; l += 1000) {
    g.beginPath(); g.moveTo(izq, Math.round(y(l)) + .5); g.lineTo(W - der, Math.round(y(l)) + .5); g.stroke();
    g.fillText(`${l / 1000} L`, izq - 6, y(l) + 4);
  }
  // Marcas de tiempo.
  g.textAlign = 'center';
  const paso = rango === 1 ? 6 * 3600 : rango === 7 ? 86400 : 5 * 86400;
  const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  let t0 = rango === 1 ? Math.ceil(H.desde / 3600) * 3600 : inicioDia(0);
  if (rango === 1) { const d = new Date(t0 * 1000); while (d.getHours() % 6) d.setHours(d.getHours() + 1); t0 = d.getTime() / 1000; }
  else while (t0 > H.desde) t0 -= paso;
  let previa = -1e9;
  for (let t = t0; t <= H.hasta; t += paso) {
    if (t < H.desde) continue;
    const d = new Date(t * 1000);
    const et = rango === 1 ? hora(t) : `${dias[d.getDay()]} ${d.getDate()}`;
    const ancho = g.measureText(et).width;
    const px = Math.min(Math.max(x(t), izq + ancho / 2), W - der - ancho / 2);
    if (px - previa < ancho + 8) continue;  // no encimar etiquetas
    g.fillText(et, px, Ht - abajo + 16);
    previa = px;
  }

  // Área y línea del nivel, cortada donde faltan reportes.
  const tramos = [];
  let tramo = [];
  for (let i = 0; i < H.t.length; i++) {
    if (H.nivel[i] === null) continue;
    if (tramo.length && H.t[i] - tramo[tramo.length - 1][0] > H.paso * 3) { tramos.push(tramo); tramo = []; }
    tramo.push([H.t[i], H.nivel[i]]);
  }
  if (tramo.length) tramos.push(tramo);
  const grad = g.createLinearGradient(0, arriba, 0, Ht - abajo);
  grad.addColorStop(0, agua1 + '66'); grad.addColorStop(1, agua1 + '08');
  for (const tr of tramos) {
    g.beginPath();
    tr.forEach(([t, v], i) => (i ? g.lineTo(x(t), y(v)) : g.moveTo(x(t), y(v))));
    g.lineTo(x(tr[tr.length - 1][0]), y(0)); g.lineTo(x(tr[0][0]), y(0)); g.closePath();
    g.fillStyle = grad; g.fill();
    g.beginPath();
    tr.forEach(([t, v], i) => (i ? g.lineTo(x(t), y(v)) : g.moveTo(x(t), y(v))));
    g.strokeStyle = agua; g.lineWidth = 2.2; g.lineJoin = 'round'; g.stroke();
  }

  // Franja de bebidas y rellenos abajo.
  const fy = Ht - 10;
  const vistos = new Set();
  for (const e of EV) {
    if (e.t < H.desde || e.t > H.hasta) continue;
    if (e.tipo === 'relleno') {
      g.fillStyle = agua;
      g.beginPath(); g.moveTo(x(e.t), fy - 6); g.lineTo(x(e.t) - 5, fy + 3); g.lineTo(x(e.t) + 5, fy + 3); g.closePath(); g.fill();
      vistos.add('relleno');
      continue;
    }
    if (!e.fiable || rango !== 1) continue;  // en 7 y 30 días serían una mancha
    g.fillStyle = colorDe(e.gato);
    g.globalAlpha = .85;
    g.beginPath(); g.arc(x(e.t), fy, Math.max(2.5, Math.min(6, Math.sqrt(e.ml) * 1.1)), 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    vistos.add(e.gato || 'nadie');
  }

  // Cursor.
  if (cursor !== null) {
    let mejor = 0;
    for (let i = 1; i < H.t.length; i++) if (Math.abs(x(H.t[i]) - cursor) < Math.abs(x(H.t[mejor]) - cursor)) mejor = i;
    const cx = x(H.t[mejor]);
    g.strokeStyle = texto; g.globalAlpha = .5; g.beginPath(); g.moveTo(cx, arriba); g.lineTo(cx, Ht - abajo); g.stroke(); g.globalAlpha = 1;
    if (H.nivel[mejor] !== null) { g.fillStyle = agua; g.beginPath(); g.arc(cx, y(H.nivel[mejor]), 4.5, 0, Math.PI * 2); g.fill(); }
    const info = $('punto_info');
    info.hidden = false;
    info.style.left = `${Math.min(Math.max(cx, 60), W - 60)}px`;
    const d = new Date(H.t[mejor] * 1000);
    const cuando = rango === 1 ? hora(H.t[mejor]) : `${dias[d.getDay()]} ${d.getDate()}, ${hora(H.t[mejor])}`;
    info.textContent = `${H.nivel[mejor] === null ? '—' : litros(H.nivel[mejor]) + ' L'} · ${cuando}`;
  } else $('punto_info').hidden = true;

  const ley = [];
  for (const gt of E.gatos) if (vistos.has(gt.id)) ley.push(`<span><i style="background:${colorDe(gt.id)}"></i>${esc(gt.nombre)}</span>`);
  if (vistos.has('nadie')) ley.push(`<span><i style="background:${SIN_GATO}"></i>Sin collar</span>`);
  if (vistos.has('relleno')) ley.push(`<span><i style="background:${agua};border-radius:2px"></i>Relleno</span>`);
  $('leyenda').innerHTML = ley.join('');
}

$('grafica').addEventListener('pointermove', ev => { cursor = ev.offsetX; pintarGrafica(); });
$('grafica').addEventListener('pointerleave', () => { cursor = null; pintarGrafica(); });
$('rango').addEventListener('click', async ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  rango = Number(b.dataset.r);
  $('rango').querySelectorAll('button').forEach(x => x.classList.toggle('activo', x === b));
  try {
    const [h, ev] = await Promise.all([api(`/v1/historial?desde=${Math.floor(ahora() - rango * 86400)}`), api(`/v1/bebidas?desde=${desdeEventos()}`)]);
    H = h;
    EV = ev.eventos;
  } catch { /* se queda la anterior */ }
  pintarGrafica();
});
window.addEventListener('resize', () => pintarGrafica());

// ---------------------------------------------------------------- avisos push

const esIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function bytesDe(b64u) {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

async function suscripcionActual() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function pintarPush() {
  const t = $('push_txt');
  ['b_push', 'b_probar', 'b_push_quitar'].forEach(id => ($(id).hidden = true));
  if (esIOS && !instalada) {
    t.textContent = 'En iPhone los avisos sólo llegan a la app instalada: toca Compartir y luego «Agregar a inicio», y abre la fuente desde ese icono.';
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    t.textContent = 'Este navegador no puede recibir avisos.';
    return;
  }
  if (Notification.permission === 'denied') {
    t.textContent = 'Bloqueaste los avisos de esta página. Se vuelven a permitir en los ajustes del navegador, en los permisos del sitio.';
    return;
  }
  const s = await suscripcionActual();
  if (s) {
    t.textContent = 'Este celular recibe los avisos: agua baja, bomba en seco, filtro, un gato que no bebe o la fuente sin reportar.';
    $('b_probar').hidden = false;
    $('b_push_quitar').hidden = false;
  } else {
    t.textContent = 'Activa los avisos para enterarte aunque no tengas la app abierta.';
    $('b_push').hidden = false;
  }
}

$('b_push').addEventListener('click', async () => {
  try {
    const permiso = await Notification.requestPermission();
    if (permiso !== 'granted') return pintarPush();
    const reg = await navigator.serviceWorker.ready;
    const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesDe(E.vapid) });
    await api('/v1/push/suscribir', { json: s.toJSON() });
  } catch (e) { alert('No se pudieron activar los avisos: ' + e.message); }
  pintarPush();
});
$('b_probar').addEventListener('click', async () => {
  try {
    const r = await api('/v1/push/probar', { method: 'POST' });
    if (!r.enviados) alert('No hay ningún celular suscrito.');
  } catch (e) { alert(e.message); }
});
async function quitarPush() {
  const s = await suscripcionActual();
  if (!s) return;
  try { await api('/v1/push/quitar', { json: { endpoint: s.endpoint } }); } catch { /* igual se quita aquí */ }
  await s.unsubscribe();
}
$('b_push_quitar').addEventListener('click', async () => { await quitarPush(); pintarPush(); });

// ---------------------------------------------------------------- instalar

window.addEventListener('beforeinstallprompt', ev => {
  ev.preventDefault();
  instalar = ev;
  $('b_instalar').hidden = false;
});
$('b_instalar').addEventListener('click', async () => {
  if (!instalar) return;
  instalar.prompt();
  await instalar.userChoice;
  instalar = null;
  $('b_instalar').hidden = true;
});

// ---------------------------------------------------------------- arranque

let reloj = null;
function arrancar() {
  mostrar(true);
  pintar();            // lo guardado de la vez pasada, mientras llega lo nuevo
  actualizar(true);
  pintarPush();
  clearInterval(reloj);
  reloj = setInterval(() => { if (!document.hidden) actualizar(); }, 20000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && token) actualizar(true); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
if (token) arrancar(); else mostrar(false);
