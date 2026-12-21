export const dashboardThemeCss = String.raw`
:root {
  color-scheme: light;
  --ds-bg: #F8FAFC;
  --ds-surface: #FFFFFF;
  --ds-surface-muted: #F1F5F9;
  --ds-text: #0F172A;
  --ds-text-secondary: #334155;
  --ds-muted: #64748B;
  --ds-border: #CBD5E1;
  --ds-primary: #16A36A;
  --ds-primary-hover: #128052;
  --ds-primary-soft: #E8F7EF;
  --ds-success: #166534;
  --ds-success-soft: #DCFCE7;
  --ds-danger: #B91C1C;
  --ds-danger-soft: #FEE2E2;
  --ds-focus: #16A36A;
  font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
html, body { background: var(--ds-bg) !important; color: var(--ds-text) !important; font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important; }
h1, h2, h3, h4, .metric { color: var(--ds-text) !important; font-weight: 750 !important; letter-spacing: -.025em; }
.metric { font-weight: 800 !important; }
label, th, .client-username, .page-subtitle { color: var(--ds-text-secondary) !important; font-weight: 600 !important; }
p, small, .muted, .dev-credit { color: var(--ds-muted); font-weight: 400; }
.card, section, .qr-panel, .login, .client-header, .client-admin-nav, .admin-switch-nav, .nav, .tabs, .more-menu-panel, dialog, .modal, .modal-content {
  background: var(--ds-surface) !important; color: var(--ds-text) !important; border-color: var(--ds-border) !important;
}
.top { background: var(--ds-surface) !important; color: var(--ds-text) !important; border-bottom: 1px solid var(--ds-border) !important; }
.top .brand, .top #evolutionHealth { color: var(--ds-text) !important; }
.top button#logout { background: var(--ds-surface-muted) !important; color: var(--ds-text-secondary) !important; border-color: var(--ds-border) !important; }
.top .connection-badge { background: var(--ds-surface-muted) !important; color: var(--ds-text-secondary) !important; }
.top .connection-badge[data-state="disconnected"] { background: var(--ds-danger-soft) !important; color: var(--ds-danger) !important; }
.top .connection-badge[data-state="connected"] { background: var(--ds-success-soft) !important; color: var(--ds-success) !important; }
.admin-switch-nav a:nth-of-type(1) svg { color: #2563EB !important; }
 .admin-switch-nav a:nth-of-type(2) svg { color: #9333EA !important; }
.admin-switch-nav {
  position: fixed !important; z-index: 30; left: 0 !important; right: auto !important; top: 0 !important; bottom: 0 !important;
  width: 220px !important; height: auto !important; margin: 0 !important; padding: 76px 12px 20px !important;
  display: flex !important; flex-direction: column !important; align-items: stretch !important; justify-content: flex-start !important;
  gap: 6px !important; background: var(--ds-surface) !important; border-right: 1px solid var(--ds-border) !important;
  border-top: 0 !important; box-shadow: none !important;
}
.admin-switch-nav a {
  display: flex !important; align-items: center; justify-content: flex-start !important; gap: 10px;
  width: 100%; min-width: 0 !important; min-height: 46px; padding: 11px 12px !important;
  background: transparent; color: var(--ds-text-secondary); text-decoration: none; font-size: 14px; font-weight: 600;
}
.client-admin-content { margin: 0 0 0 244px !important; max-width: none !important; padding: 28px 32px 96px !important; }
@media (min-width: 768px) and (max-width: 1023px) {
  .admin-switch-nav { width: 188px !important; }
  .client-admin-content { margin-left: 204px !important; padding: 24px 20px 96px !important; }
}
@media (max-width: 767px) {
  .admin-switch-nav {
    left: 0 !important; right: 0 !important; top: auto !important; bottom: 0 !important; width: 100% !important; height: auto !important;
    flex-direction: row !important; align-items: center !important; justify-content: center !important; padding: 8px !important;
    border-right: 0 !important; border-top: 1px solid var(--ds-border) !important; box-shadow: 0 -4px 18px rgba(15,23,42,.08) !important;
  }
  .admin-switch-nav a { flex: 1; justify-content: center !important; min-height: 44px; padding: 9px 6px !important; }
  .client-admin-content { margin: 0 !important; padding: 70px 14px 112px !important; }
}
.card, section, .qr-panel { box-shadow: 0 1px 3px rgba(15,23,42,.06) !important; }
input, textarea, select {
  background: var(--ds-surface) !important; color: var(--ds-text) !important; border: 1px solid var(--ds-border) !important;
  font: inherit; border-radius: 8px !important;
}
button, .nav a, .tabs button, .admin-switch-nav a, .client-admin-nav > a {
  color: var(--ds-text-secondary); font-weight: 600 !important; border-radius: 8px !important;
}
button.primary, .primary, #unlock, .client-admin-content button.primary, .client-admin-content button#unlock {
  background: var(--ds-primary) !important; border-color: var(--ds-primary) !important; color: #FFFFFF !important;
}
button.primary:hover, .primary:hover { background: var(--ds-primary-hover) !important; border-color: var(--ds-primary-hover) !important; }
.nav a.active, .tabs button.active, .client-admin-nav > a[aria-current] {
  background: var(--ds-primary-soft) !important; border-color: #BFDBFE !important; color: var(--ds-primary) !important;
}
.admin-switch-nav a[aria-current="page"] {
  background: #16A36A !important; border-color: #16A36A !important; color: #FFFFFF !important;
}
a { color: var(--ds-primary); }
.connection-badge[data-state="connected"], .status[data-state="open"] { background: var(--ds-success-soft) !important; color: var(--ds-success) !important; }
.connection-badge[data-state="disconnected"], .status[data-state="close"] { background: var(--ds-danger-soft) !important; color: var(--ds-danger) !important; }
.dev-credit { color: var(--ds-muted) !important; }
.dev-credit a { color: var(--ds-primary) !important; }
.theme-toggle { background: var(--ds-surface-muted) !important; color: var(--ds-text) !important; border: 1px solid var(--ds-border) !important; }
 .nav a svg, .tabs button svg, .client-admin-nav svg, .admin-switch-nav svg {
  width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round;
}
.nav a:nth-of-type(1) svg, .tabs button[data-tab="dashboard"] svg { color: #2563EB !important; }
.nav a:nth-of-type(2) svg, .tabs button[data-tab="instances"] svg { color: #0284C7 !important; }
.nav a:nth-of-type(3) svg, .tabs button[data-tab="contacts"] svg { color: #9333EA !important; }
.nav a:nth-of-type(4) svg, .tabs button[data-tab="campaigns"] svg { color: #EA5808 !important; }
.nav a:nth-of-type(5) svg, .tabs button[data-tab="templates"] svg { color: #DB2777 !important; }
.nav a:nth-of-type(6) svg, .tabs button[data-tab="webhooks"] svg { color: #0891B2 !important; }
.client-admin-nav > a:nth-of-type(1) svg { color: #2563EB !important; }
.client-admin-nav > a:nth-of-type(2) svg { color: #0284C7 !important; }
.client-admin-nav > a:nth-of-type(3) svg { color: #9333EA !important; }
.whatsapp-logo svg, .whatsapp-brand svg { color: #25D366 !important; }
button:focus-visible, a:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible {
  outline: 3px solid var(--ds-focus) !important; outline-offset: 2px;
}
table { border-color: var(--ds-border); }
th, td { border-bottom-color: var(--ds-border) !important; }
 .admin-page-head { background: var(--ds-surface) !important; color: var(--ds-text) !important; border: 1px solid var(--ds-border) !important; }
.admin-page-head h1, .admin-page-head .page-subtitle { color: var(--ds-text) !important; opacity: 1 !important; }
.client-admin-content .card, .client-admin-content section { background: var(--ds-surface) !important; color: var(--ds-text) !important; border-color: var(--ds-border) !important; }
html[data-theme="dark"] {
  color-scheme: dark;
  --ds-bg: #0B141A;
  --ds-surface: #17232B;
  --ds-surface-muted: #22313A;
  --ds-text: #F8FAFC;
  --ds-text-secondary: #E2E8F0;
  --ds-muted: #B6C2CC;
  --ds-border: #475569;
  --ds-primary: #4ADE80;
  --ds-primary-hover: #86EFAC;
  --ds-primary-soft: #14532D;
  --ds-success: #86EFAC;
  --ds-success-soft: #14532D;
  --ds-danger: #FCA5A5;
  --ds-danger-soft: #7F1D1D;
  --ds-focus: #86EFAC;
}
html[data-theme="dark"], html[data-theme="dark"] body { background: var(--ds-bg) !important; color: var(--ds-text) !important; }
html[data-theme="dark"] h1, html[data-theme="dark"] h2, html[data-theme="dark"] h3, html[data-theme="dark"] h4,
html[data-theme="dark"] label, html[data-theme="dark"] .metric { color: var(--ds-text) !important; }
html[data-theme="dark"] p, html[data-theme="dark"] small, html[data-theme="dark"] .muted,
html[data-theme="dark"] .page-subtitle, html[data-theme="dark"] .dev-credit { color: var(--ds-muted) !important; }
html[data-theme="dark"] .card, html[data-theme="dark"] section, html[data-theme="dark"] .client-admin-content .card, html[data-theme="dark"] .client-admin-content section, html[data-theme="dark"] .qr-panel,
html[data-theme="dark"] .login, html[data-theme="dark"] .client-header, html[data-theme="dark"] .client-admin-nav,
html[data-theme="dark"] .admin-switch-nav, html[data-theme="dark"] .nav, html[data-theme="dark"] .tabs,
html[data-theme="dark"] .more-menu-panel, html[data-theme="dark"] dialog, html[data-theme="dark"] .modal, html[data-theme="dark"] .modal-content, html[data-theme="dark"] .admin-page-head, html[data-theme="dark"] .top {
  background: var(--ds-surface) !important; color: var(--ds-text) !important; border-color: var(--ds-border) !important;
}
html[data-theme="dark"] dialog, html[data-theme="dark"] .modal, html[data-theme="dark"] .modal-content { background: var(--ds-surface) !important; color: var(--ds-text) !important; border-color: var(--ds-border) !important; }
html[data-theme="dark"] input, html[data-theme="dark"] textarea, html[data-theme="dark"] select {
  background: var(--ds-surface-muted) !important; color: var(--ds-text) !important; border-color: var(--ds-border) !important;
}
html[data-theme="dark"] input::placeholder, html[data-theme="dark"] textarea::placeholder { color: var(--ds-muted) !important; opacity: 1; }
html[data-theme="dark"] .client-admin-content #msg { background: #422006 !important; color: #FDE68A !important; border: 1px solid #92400E !important; }
html[data-theme="dark"] .client-admin-content .error-state, html[data-theme="dark"] .client-admin-content .qr-error {
  background: #450A0A !important; color: #FCA5A5 !important; border-color: #7F1D1D !important;
}
html[data-theme="dark"] .client-admin-content .field-error { color: #FCA5A5 !important; }

html[data-theme="dark"] button, html[data-theme="dark"] .nav a, html[data-theme="dark"] .tabs button,
html[data-theme="dark"] .admin-switch-nav a, html[data-theme="dark"] .client-admin-nav > a {
  background: var(--ds-surface-muted); color: var(--ds-text-secondary) !important; border-color: var(--ds-border) !important;
}
html[data-theme="dark"] button.primary, html[data-theme="dark"] .primary, html[data-theme="dark"] #unlock,
html[data-theme="dark"] .client-admin-content button.primary, html[data-theme="dark"] .client-admin-content button#unlock {
  background: var(--ds-primary) !important; color: #0B141A !important; border-color: var(--ds-primary) !important;
}
html[data-theme="dark"] .nav a.active, html[data-theme="dark"] .tabs button.active,
html[data-theme="dark"] .client-admin-nav > a[aria-current] {
  background: var(--ds-primary-soft) !important; color: #BFDBFE !important; border-color: #315783 !important;
}
html[data-theme="dark"] .admin-switch-nav a[aria-current="page"] {
  background: #16A36A !important; color: #FFFFFF !important; border-color: #16A36A !important;
}
html[data-theme="dark"] .nav a:not(.active), html[data-theme="dark"] .tabs button:not(.active) {
  background: #17243A !important; color: #CBD5E1 !important; border-color: #334155 !important;
}
html[data-theme="dark"] a, html[data-theme="dark"] .dev-credit a { color: #93C5FD !important; }
html[data-theme="dark"] .brand, html[data-theme="dark"] .login-brand, html[data-theme="dark"] .client-header .brand, html[data-theme="dark"] .top .brand { color: var(--ds-text) !important; }
html[data-theme="dark"] .admin-switch-nav a:not([aria-current="page"]) { background: transparent !important; color: var(--ds-text-secondary) !important; }
html[data-theme="dark"] .theme-toggle { background: var(--ds-surface-muted) !important; color: var(--ds-text) !important; border-color: var(--ds-border) !important; }
html[data-theme="dark"] th, html[data-theme="dark"] td { color: var(--ds-text-secondary) !important; border-bottom-color: var(--ds-border) !important; }
html[data-theme="dark"] .connection-badge[data-state="connected"], html[data-theme="dark"] .status[data-state="open"] {
  background: var(--ds-success-soft) !important; color: var(--ds-success) !important;
}
html[data-theme="dark"] .connection-badge[data-state="disconnected"], html[data-theme="dark"] .status[data-state="close"] {
  background: var(--ds-danger-soft) !important; color: var(--ds-danger) !important;
}

/* Unified WhatsApp-green dashboard language. Layout-only overrides: all displayed values
   remain owned by the existing API responses and database queries. */
:root { --ds-primary:#16A36A; --ds-primary-hover:#128052; --ds-primary-soft:#E8F7EF; --ds-focus:#16A36A; }
body { font-size:14px; }
.card, section, .qr-panel, .metric-card, .stat-card { border-radius:14px !important; box-shadow:0 2px 10px rgba(15,23,42,.055) !important; }
button.primary, .primary, #unlock { background:#16A36A !important; border-color:#16A36A !important; color:#fff !important; }
button.primary:hover, .primary:hover { background:#128052 !important; border-color:#128052 !important; }
.nav a.active, .tabs button.active, .client-admin-nav > a[aria-current], .admin-switch-nav a[aria-current="page"] {
 background:#E8F7EF !important; border-color:#B9E7CB !important; color:#128052 !important;
}
.admin-switch-nav a[aria-current="page"] { background:#16A36A !important; color:#fff !important; border-color:#16A36A !important; }
a { color:#128052; }
.dev-credit { font-size:11px !important; line-height:1.35; padding:12px 8px !important; white-space:normal; }
.dev-credit a { color:#128052 !important; }
.help-fab, .client-help-floating { background:#16A36A !important; color:#fff !important; box-shadow:0 8px 22px rgba(22,163,106,.24) !important; }
.top { min-height:64px; }
input, textarea, select { min-height:40px; }
.tablewrap, .scroll { max-width:100%; overflow-x:hidden !important; }
table { width:100% !important; min-width:0 !important; table-layout:fixed; }
th, td { overflow-wrap:anywhere; }
.status, .pill, [data-state="connected"], [data-status="active"] { border-radius:999px !important; }
@media (max-width:639px) {
 html, body { max-width:100%; overflow-x:hidden !important; }
 body { font-size:14px !important; }
 h1 { font-size:20px !important; } h2 { font-size:19px !important; } h3 { font-size:17px !important; }
 .shell, .client-admin-content, .wrap { width:auto !important; max-width:100% !important; margin:0 !important; padding:68px 12px 116px !important; }
 .shell, .wrap { padding:12px 12px calc(112px + env(safe-area-inset-bottom)) !important; }
 .dev-credit { position:static !important; z-index:auto !important; left:auto !important; right:auto !important; bottom:auto !important; width:auto !important; margin:16px 0 0 !important; padding:12px 8px !important; background:transparent !important; white-space:normal !important; text-align:center !important; font-size:11px !important; }
 .admin-switch-nav { position:static !important; inset:auto !important; left:auto !important; right:auto !important; top:auto !important; bottom:auto !important; width:auto !important; height:auto !important; margin:10px 0 12px !important; padding:6px 8px !important; gap:4px !important; z-index:auto !important; border:1px solid var(--ds-border) !important; border-radius:12px !important; box-shadow:0 2px 10px rgba(15,23,42,.05) !important; }
 .admin-switch-nav a { min-width:0 !important; flex:1 1 0 !important; min-height:38px !important; padding:6px 3px !important; font-size:12px !important; }
 .client-admin-content { padding-top:116px !important; }
 .nav { left:0 !important; right:0 !important; bottom:0 !important; width:100% !important; }
 .card, section { padding:13px !important; margin-left:0 !important; margin-right:0 !important; }
 .dev-credit { position:static !important; z-index:auto !important; left:auto !important; right:auto !important; bottom:auto !important; width:auto !important; box-sizing:border-box !important; margin:16px 0 0 !important; background:transparent !important; padding:12px 8px !important; text-align:center !important; white-space:normal !important; font-size:11px !important; }
 .help-fab, .client-help-floating { right:14px !important; bottom:132px !important; min-height:42px !important; padding:0 13px !important; z-index:36 !important; background:#16A36A !important; color:#fff !important; }
 .tablewrap, .scroll { overflow:visible !important; }
 table { display:block !important; width:100% !important; min-width:0 !important; }
 thead, tr:has(th) { display:none !important; }
 tbody { display:block !important; width:100% !important; }
 tbody tr { display:grid !important; grid-template-columns:repeat(2,minmax(0,1fr)) !important; gap:8px 12px !important; width:100% !important; margin:0 0 10px !important; padding:12px !important; border:1px solid var(--ds-border) !important; border-radius:12px !important; background:var(--ds-surface) !important; }
 td { display:flex !important; flex-direction:column !important; justify-content:flex-start !important; gap:2px !important; min-width:0 !important; width:auto !important; padding:3px 0 !important; border:0 !important; white-space:normal !important; overflow-wrap:anywhere !important; }
 td::before { content:attr(data-label); display:block; color:var(--ds-muted); font-size:10px; line-height:1.25; font-weight:650; }
 td:last-child { grid-column:1 / -1; display:flex !important; flex-direction:row !important; justify-content:flex-end !important; gap:6px !important; }
 td:last-child::before { content:none; }
 .grid { display:grid !important; grid-template-columns:repeat(2,minmax(0,1fr)) !important; gap:10px !important; }
 .grid > * { min-width:0 !important; }
 .row { flex-wrap:wrap !important; gap:8px !important; }
 .row > * { min-width:0 !important; max-width:100% !important; }
 input, textarea, select, button { max-width:100%; }
}
@media (min-width:640px) and (max-width:767px) {
 .shell, .client-admin-content, .wrap { margin:0 !important; padding:70px 18px 110px !important; }
}


/* Admin client administration: retain existing row fields and turn each API row into a card. */
.client-admin-content #create { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px 14px; }
.client-admin-content #create h3, .client-admin-content #create p, .client-admin-content #create button { grid-column:1 / -1; }
.client-admin-content #create input { width:100%; max-width:none; margin:0; }
.client-admin-content #rows .scroll { overflow:visible !important; }
.client-admin-content #rows table { display:block; width:100%; min-width:0; }
.client-admin-content #rows table tr:has(th) { display:none; }
.client-admin-content #rows table tbody { display:grid; gap:12px; }
.client-admin-content #rows table tbody tr { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:10px 14px; padding:16px; margin:0; border:1px solid var(--ds-border); border-radius:14px; background:var(--ds-surface); box-shadow:0 2px 10px rgba(15,23,42,.05); }
.client-admin-content #rows table td { display:flex; flex-direction:column; min-width:0; gap:3px; padding:3px 0; border:0; overflow-wrap:anywhere; }
.client-admin-content #rows table td::before { content:attr(data-label); color:var(--ds-muted); font-size:10px; font-weight:650; }
.client-admin-content #rows table td:first-child { grid-column:span 2; font-weight:700; }
.client-admin-content #rows table td:last-child { justify-content:center; }
.client-admin-content .table-tools { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:12px; }
.client-admin-content .table-tools input { flex:1 1 220px; max-width:none; margin:0; }
.client-admin-content .table-tools select { min-width:140px; }
.client-dashboard .dashboard-stat, .client-dashboard .dashboard-panel { border-radius:14px !important; box-shadow:0 2px 10px rgba(15,23,42,.055) !important; }
.client-dashboard .dashboard-stat-icon, .client-dashboard .dashboard-action-icon { background:#E8F7EF !important; color:#128052 !important; }
.client-dashboard .dashboard-stat .metric, .client-dashboard .dashboard-panel-head h2 { color:var(--ds-text) !important; }
.client-dashboard .dashboard-action { border-radius:12px !important; }
.client-dashboard .status-active, .client-dashboard .status-connected { background:#E8F7EF !important; color:#128052 !important; }
.client-dashboard .status-inactive, .client-dashboard .status-disconnected { background:#FEE2E2 !important; color:#B91C1C !important; }
.client-dashboard button.primary, .client-dashboard .primary { background:#16A36A !important; border-color:#16A36A !important; }
@media (max-width:639px) {
 /* Leave scroll clearance after the footer, which is a sibling of #app, so it cannot sit beneath the fixed Help pill. */
 body { padding-bottom:80px !important; }
 .client-admin-content #create { grid-template-columns:1fr; }
 .client-admin-content #rows table tbody tr { grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px 12px; }
 .client-admin-content #rows table td:first-child { grid-column:1 / -1; }
 .client-admin-content #rows table td:last-child { grid-column:1 / -1; flex-direction:row; justify-content:flex-end; }
 .client-admin-content #rows table td:last-child::before { content:none; }
 .client-admin-content .table-tools { align-items:stretch; }
 .client-admin-content .table-tools input, .client-admin-content .table-tools select { flex:1 1 100%; }
}


.instance-actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.instance-actions button { min-height:34px; padding:7px 10px; }
.instance-more { position:relative; }
.instance-more summary { display:flex; align-items:center; justify-content:center; width:36px; height:36px; list-style:none; cursor:pointer; border:1px solid var(--ds-border); border-radius:9px; color:var(--ds-text-secondary); }
.instance-more summary::-webkit-details-marker { display:none; }
.instance-more > div { position:absolute; right:0; top:calc(100% + 6px); z-index:20; display:grid; min-width:140px; gap:5px; padding:7px; background:var(--ds-surface); border:1px solid var(--ds-border); border-radius:10px; box-shadow:0 8px 24px rgba(15,23,42,.12); }
.instance-more > div button { justify-content:flex-start; width:100%; }
html[data-theme="dark"] .instance-more > div { background:var(--ds-surface); border-color:var(--ds-border); }


/* Campaign workflow: existing form controls only; no draft action is fabricated. */
#sendCampaign, #send, #create { background:#16A36A !important; border-color:#16A36A !important; color:#fff !important; }
#sendCampaign, #send { position:sticky; bottom:78px; z-index:8; box-shadow:0 5px 18px rgba(22,163,106,.18); }
#campName, #campInstance, #campGroup, #campContacts, #campTemplate, #campMessage, #campMode, #campTime,
#message, #campName, #campInstance, #campContacts, #template, #campaignMode, #campaignImageFile, #campaignDelay,
#campaignLimit, #dailyLimit, #startMode, #schedule, #failureLimit { max-width:100%; }
.status-pill { display:inline-flex; align-items:center; gap:5px; width:max-content; max-width:100%; padding:4px 9px; border-radius:999px; background:#E8F7EF; color:#128052; font-size:12px; font-weight:650; }
.status-pill::before { content:""; width:6px; height:6px; border-radius:50%; background:currentColor; }
.status-pill.disabled, .status-pill.disconnected { background:#FEE2E2; color:#B91C1C; }
html[data-theme="dark"] .status-pill { background:#14532D; color:#86EFAC; }
html[data-theme="dark"] .status-pill.disabled, html[data-theme="dark"] .status-pill.disconnected { background:#7F1D1D; color:#FCA5A5; }
@media (max-width:639px) {
 .nav { top:auto !important; left:0 !important; right:0 !important; bottom:0 !important; width:100% !important; height:auto !important; padding:6px 8px calc(6px + env(safe-area-inset-bottom)) !important; flex-direction:row !important; align-items:center !important; justify-content:space-around !important; z-index:40 !important; }
 .nav a { flex:1 1 0 !important; min-width:0 !important; justify-content:center !important; padding:7px 3px !important; font-size:11px !important; }
 .tabs button[data-tab="templates"], .tabs button[data-tab="webhooks"], .tabs #logout { display:none !important; }
 .tabs { display:flex !important; justify-content:space-around !important; gap:2px !important; }
 .client-help-floating { bottom:132px !important; }
}


@media (min-width:640px) and (max-width:1023px) {
 html, body { max-width:100%; overflow-x:hidden !important; }
 .client-admin-content { margin-left:224px !important; width:calc(100vw - 224px) !important; max-width:calc(100vw - 224px) !important; box-sizing:border-box !important; padding:22px 14px 90px !important; overflow-x:hidden !important; }
 .client-admin-content #rows table tbody tr { grid-template-columns:repeat(3,minmax(0,1fr)) !important; }
 .client-admin-content #rows table td:last-child { grid-column:1 / -1; flex-direction:row !important; justify-content:flex-end !important; }
 .client-admin-content #rows table td { overflow-wrap:anywhere; }
 .client-admin-content .table-tools { flex-wrap:wrap !important; }
}


@media (min-width:1024px) and (max-width:1199px) {
 .client-admin-content { padding-left:20px !important; padding-right:20px !important; }
 .client-admin-content #rows table tbody tr { grid-template-columns:repeat(4,minmax(0,1fr)) !important; }
 .client-admin-content #rows table td:last-child { grid-column:1 / -1; flex-direction:row !important; justify-content:flex-end !important; }
}


*, *::before, *::after { box-sizing:border-box; }
.client-admin-content input, .client-admin-content select, .client-admin-content textarea, .client-admin-content button { box-sizing:border-box !important; max-width:100% !important; }
.client-admin-content #create input { width:100% !important; max-width:100% !important; }

@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; } }
`;
