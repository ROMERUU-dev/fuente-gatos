// Dónde está el receptor. Publicada en fuente.cimasim.online, es el Worker de Cloudflare;
// en la prueba local (nube/prueba/servidor.mjs) es el mismo servidor que da la página.
window.FUENTE_API = location.hostname === 'fuente.cimasim.online' ? 'https://fuente-api.cimasim.online' : '';
