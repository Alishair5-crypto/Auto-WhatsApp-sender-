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
  --ds-primary: #1D4ED8;
  --ds-primary-hover: #1E40AF;
  --ds-primary-soft: #EFF6FF;
  --ds-success: #166534;
  --ds-success-soft: #DCFCE7;
  --ds-danger: #B91C1C;
  --ds-danger-soft: #FEE2E2;
  --ds-focus: #2563EB;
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
.client-admin-content > .admin-switch-nav {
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
@media (max-width: 768px) {
  .client-admin-content > .admin-switch-nav {
    left: 0 !important; right: 0 !important; top: auto !important; bottom: 0 !important; width: 100% !important; height: auto !important;
    flex-direction: row !important; align-items: center !important; justify-content: center !important; padding: 8px !important;
    border-right: 0 !important; border-top: 1px solid var(--ds-border) !important; box-shadow: 0 -4px 18px rgba(15,23,42,.08) !important;
  }
  .client-admin-content > .admin-switch-nav a { flex: 1; justify-content: center !important; min-height: 44px; padding: 9px 6px !important; }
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
  background: #1D4ED8 !important; border-color: #1D4ED8 !important; color: #FFFFFF !important;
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
  --ds-primary: #60A5FA;
  --ds-primary-hover: #93C5FD;
  --ds-primary-soft: #1E3A5F;
  --ds-success: #86EFAC;
  --ds-success-soft: #14532D;
  --ds-danger: #FCA5A5;
  --ds-danger-soft: #7F1D1D;
  --ds-focus: #93C5FD;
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
  background: #1D4ED8 !important; color: #FFFFFF !important; border-color: #1D4ED8 !important;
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
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; } }
/* Dashboard tab changes do not show a blue loading rail/spinner. */
.loading:before { display: none !important; }
`;
