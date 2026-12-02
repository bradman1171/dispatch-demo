// Applies the saved theme before the page draws (no flash of the wrong colors).
// Mode: 'auto' (Match My Computer, default), 'light' or 'dark'. Palette: one of the theme pairs
// (section 25); Lagoon is the default. Classic Teal is the base styles and needs no attribute. Older browsers kept the mode under
// 'gauges.theme' (the app's old name): it's read once and moved to 'dispatch.theme'.
(function () {
  var t = 'auto', p = '';
  try {
    t = localStorage.getItem('dispatch.theme') || localStorage.getItem('gauges.theme') || 'auto';
    if (localStorage.getItem('gauges.theme')) { localStorage.setItem('dispatch.theme', t); localStorage.removeItem('gauges.theme'); }
    p = localStorage.getItem('dispatch.palette') || 'lagoon';
  } catch (e) { t = 'auto'; p = 'lagoon'; }
  if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
  if (p && p !== 'teal') document.documentElement.setAttribute('data-palette', p);
})();

// Tab icon follows the theme: the palette's accent, and its light or dark version for the mode in use
// (Light, Dark, or Match My Computer). Called again whenever the theme, palette or computer setting changes.
(function () {
  var ICON = { // palette: [light tile, light glyph, dark tile, dark glyph]
    teal: ['#0F766E', '#FFFFFF', '#2BB3A3', '#0F1312'],
    harbor: ['#1D4ED8', '#FFFFFF', '#7DBAFF', '#0A1A30'],
    copper: ['#9A4516', '#FFFFFF', '#E8A067', '#2A1606'],
    amethyst: ['#6D3FC4', '#FFFFFF', '#C4AAFF', '#1E1238'],
    graphite: ['#374151', '#FFFFFF', '#CBD5E1', '#14181D'],
    crimson: ['#B91C1C', '#FFFFFF', '#F2A3AA', '#120D0E'],
    pine: ['#2F6B3A', '#FFFFFF', '#7FD18E', '#0B1F10'],
    lagoon: ['#0E7490', '#FFFFFF', '#5ED3EC', '#062A33'],
    marigold: ['#9A5A06', '#FFFFFF', '#F5B451', '#2A1A02'],
    rose: ['#BE185D', '#FFFFFF', '#F9A8D4', '#3A0A22'],
    indigo: ['#4338CA', '#FFFFFF', '#A5B4FC', '#14114A'],
    olive: ['#56651C', '#FFFFFF', '#C5D86D', '#1D2306'],
  };
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function setIcon() {
    var root = document.documentElement, mode = root.getAttribute('data-theme');
    var dark = mode === 'dark' || (mode !== 'light' && !!(mq && mq.matches));
    var c = ICON[root.getAttribute('data-palette')] || ICON.teal, tile = dark ? c[2] : c[0], glyph = dark ? c[3] : c[1];
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="' + tile + '"/><path d="M8.5 9.5h15a2 2 0 0 1 2 2v2.6a1.9 1.9 0 0 0 0 3.8v2.6a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-2.6a1.9 1.9 0 0 0 0-3.8v-2.6a2 2 0 0 1 2-2z" fill="' + glyph + '"/><path d="M11.5 16h8M16.5 12.8l3.2 3.2-3.2 3.2" fill="none" stroke="' + tile + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var href = 'data:image/svg+xml,' + encodeURIComponent(svg);
    var links = document.querySelectorAll('link[rel="icon"]'), link = null;
    for (var i = 0; i < links.length; i++) { if (links[i].type === 'image/svg+xml' && !link) link = links[i]; else links[i].parentNode.removeChild(links[i]); }
    if (!link) { link = document.createElement('link'); link.rel = 'icon'; link.type = 'image/svg+xml'; document.head.appendChild(link); }
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    var meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', dark ? '#0F1312' : '#EEF0EE');
  }
  window.dispatchIcon = setIcon;
  setIcon();
  if (mq) { if (mq.addEventListener) mq.addEventListener('change', setIcon); else if (mq.addListener) mq.addListener(setIcon); }
})();
