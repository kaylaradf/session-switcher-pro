import {
  DEFAULT_UPDATE_REPO,
  MESSAGE_ACTIONS,
  SESSION_COLORS
} from "../shared/constants.js";
import { findMatchingSiteGroup } from "../shared/domain.js";
import type {
  CookieExportFormat,
  NavigationMode,
  OpenMode,
  ScopeMode,
  SessionMeta,
  SiteGroup,
  ThemeMode,
  UpdateCheckState
} from "../shared/types.js";
import { resolveTargetTabId, uiApi } from "./api.js";
import { ICONS } from "./icons.js";
import {
  createInitialUiState,
  escapeHtml,
  formatEpochDate,
  formatRelativeTime,
  type MainTab
} from "./state.js";

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
}

class TahoeSessionApp {
  private ui = createInitialUiState();
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private isBusy = false;
  private refreshDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPrivateSessionId: string | null = null;
  private pendingIncognitoSettingsUrl: string | null = null;

  async init(): Promise<void> {
    this.mountStaticIcons();
    this.cacheWindowId();
    this.bindEvents();
    this.renderColorPicker();
    await this.refresh();
  }

  private mountStaticIcons(): void {
    $("scopeChevron").innerHTML = ICONS.chevronDown;
    $("quickSwapBtn").innerHTML = ICONS.swap;
    $("dockSidebarBtn").innerHTML = ICONS.sidebar;
    $("settingsBtn").innerHTML = ICONS.sliders;
    $("menuBtn").innerHTML = ICONS.more;
    $("saveBtnIcon").innerHTML = ICONS.plus;
    $("cleanBtnIcon").innerHTML = ICONS.sparkles;
    $("searchIcon").innerHTML = ICONS.search;
    $("allSearchIcon").innerHTML = ICONS.search;
    $("cookieSearchIcon").innerHTML = ICONS.search;
  }

  private cacheWindowId(): void {
    try {
      chrome.windows.getCurrent((win) => {
        if (win?.id) this.ui.windowId = win.id;
      });
    } catch {
      // ignore
    }
  }

  private applyTheme(theme: ThemeMode): void {
    let resolved: "light" | "dark" = "dark";
    if (theme === "light") {
      resolved = "light";
    } else if (theme === "dark") {
      resolved = "dark";
    } else {
      const prefersLight =
        window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
      resolved = prefersLight ? "light" : "dark";
    }
    document.documentElement.setAttribute("data-theme", resolved);
  }

  private setLoading(active: boolean, text = "Applying isolated session…"): void {
    this.isBusy = active;
    $("loadingText").textContent = text;
    $("loadingOverlay").classList.toggle("hidden", !active);
    const dis = active || !this.ui.inspection?.supported;
    $<HTMLButtonElement>("saveBtn").disabled = dis;
    $<HTMLButtonElement>("newSessionBtn").disabled = dis;
    $<HTMLButtonElement>("quickSwapBtn").disabled =
      active || !this.ui.inspection?.supported || !this.ui.inspection?.previousSessionId;
  }

  private showToast(
    message: string,
    kind: "success" | "warning" | "error" = "success",
    undoAction?: () => Promise<void>
  ): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    const toast = $("toastBanner");
    toast.className = `glass-toast toast-${kind}`;
    $("toastMessage").textContent = message;

    const undoBtn = $("toastUndoBtn");
    if (undoAction) {
      this.ui.undoAction = undoAction;
      undoBtn.classList.remove("hidden");
    } else {
      this.ui.undoAction = null;
      undoBtn.classList.add("hidden");
    }

    if (kind !== "error") {
      this.toastTimer = setTimeout(() => {
        toast.classList.add("hidden");
        this.ui.undoAction = null;
      }, undoAction ? 7500 : 4800);
    }
  }

  private openModal(modalId: string): void {
    $(modalId).classList.add("show");
  }

  private closeModal(modalId: string): void {
    $(modalId).classList.remove("show");
  }

  private closeAllModals(): void {
    document.querySelectorAll(".sheet-modal.show").forEach((el) => el.classList.remove("show"));
  }

  scheduleRefresh(): void {
    if (this.refreshDebounceTimer) clearTimeout(this.refreshDebounceTimer);
    this.refreshDebounceTimer = setTimeout(() => {
      if (!this.isBusy) {
        void this.refresh();
      }
    }, 150);
  }

  async refresh(): Promise<void> {
    try {
      this.ui.tabId = await resolveTargetTabId();
      const inspection = await uiApi.inspectSite(this.ui.tabId);
      this.ui.inspection = inspection;
      if (inspection.windowId > 0) this.ui.windowId = inspection.windowId;
      this.applyTheme(inspection.settings.theme);
      this.renderHeader();
      this.renderUpdateBanner();
      this.renderTelemetry();
      this.renderSessions();

      if (this.ui.activeTab === "all") {
        await this.loadAndRenderAllSites();
      } else if (this.ui.activeTab === "tools") {
        await this.loadAndRenderTools();
      }
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async switchMainTab(tab: MainTab): Promise<void> {
    this.ui.activeTab = tab;
    document.querySelectorAll<HTMLButtonElement>(".seg-btn[data-tab]").forEach((btn) => {
      const isSelected = btn.getAttribute("data-tab") === tab;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-selected", String(isSelected));
    });
    $("viewSite").classList.toggle("active", tab === "site");
    $("viewAll").classList.toggle("active", tab === "all");
    $("viewTools").classList.toggle("active", tab === "tools");

    if (tab === "all") {
      await this.loadAndRenderAllSites();
    } else if (tab === "tools") {
      await this.loadAndRenderTools();
    }
  }

  private renderHeader(): void {
    const ins = this.ui.inspection;
    if (!ins) return;

    $("incognitoBadge").classList.toggle("hidden", !ins.incognito);

    if (!ins.supported) {
      $("siteTitle").textContent = "Unsupported Page";
      $("scopePillText").textContent = "Navigate to any website";
      $<HTMLButtonElement>("saveBtn").disabled = true;
      $<HTMLButtonElement>("newSessionBtn").disabled = true;
      $<HTMLButtonElement>("quickSwapBtn").disabled = true;
      return;
    }

    $<HTMLButtonElement>("saveBtn").disabled = false;
    $<HTMLButtonElement>("newSessionBtn").disabled = false;
    $<HTMLButtonElement>("quickSwapBtn").disabled = !ins.previousSessionId;

    if (ins.scopeMode === "group" && ins.activeGroup) {
      $("siteTitle").textContent = ins.activeGroup.name;
      $("scopePillText").textContent = `${ins.rootDomain} · ${ins.matchedDomains.length} domains`;
    } else if (ins.scopeMode === "exact") {
      $("siteTitle").textContent = ins.hostname;
      $("scopePillText").textContent = "Exact Host Only";
    } else {
      $("siteTitle").textContent = ins.rootDomain;
      $("scopePillText").textContent = "Root + Subdomains";
    }

    const viewBtn = $("viewModeBtn");
    viewBtn.innerHTML = ins.viewMode === "grid" ? ICONS.list : ICONS.grid;
    viewBtn.title = ins.viewMode === "grid" ? "List view" : "Grid view";
  }

  private renderTelemetry(): void {
    const ins = this.ui.inspection;
    if (!ins || !ins.supported) {
      $("telemetryRow").classList.add("hidden");
      return;
    }
    $("telemetryRow").classList.remove("hidden");
    const s = ins.liveStats;
    const cookieChip = $("chipCookies");
    cookieChip.textContent =
      s.partitionedCookies > 0
        ? `Cookies ${s.cookies} · ${s.partitionedCookies}P`
        : `Cookies ${s.cookies}`;
    cookieChip.title = `Total: ${s.cookies} | Partitioned (CHIPS): ${s.partitionedCookies} | HttpOnly: ${s.httpOnlyCookies}`;

    $("chipLS").textContent = `LS ${s.localStorageKeys}`;
    $("chipIDB").textContent = `IDB ${s.idbDatabases}`;
    $("chipTabs").textContent = `Tabs ${s.openMatchingTabs}`;

    $("driftSyncPill").classList.toggle("hidden", !ins.hasLiveDrift);
  }

  private renderTagFilterBar(sessions: SessionMeta[]): void {
    const bar = $("tagFilterRow");
    const tags = Array.from(new Set(sessions.flatMap((s) => s.tags || []))).sort();
    if (tags.length === 0) {
      bar.classList.add("hidden");
      this.ui.activeTagFilter = "";
      return;
    }
    bar.classList.remove("hidden");
    const allChip = `<button class="tag-chip ${this.ui.activeTagFilter === "" ? "active" : ""}" data-tag-filter="">All</button>`;
    const chips = tags
      .map(
        (t) =>
          `<button class="tag-chip ${this.ui.activeTagFilter === t ? "active" : ""}" data-tag-filter="${escapeHtml(t)}">${escapeHtml(t)}</button>`
      )
      .join("");
    bar.innerHTML = allChip + chips;

    bar.querySelectorAll<HTMLButtonElement>("[data-tag-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ui.activeTagFilter = btn.getAttribute("data-tag-filter") || "";
        this.renderSessions();
      });
    });
  }

  private renderSessions(): void {
    const listEl = $("sessionsList");
    const ins = this.ui.inspection;
    if (!ins) return;

    listEl.classList.toggle("grid-view", ins.viewMode === "grid");

    if (!ins.supported) {
      listEl.classList.remove("grid-view");
      $("tagFilterRow").classList.add("hidden");
      listEl.innerHTML = `
        <div class="empty-glass">
          <strong>System Browser Tab</strong>
          Open a site like <strong>muse.ai</strong> or <strong>facebook.com</strong>, or use the <em>All Sites</em> tab to jump directly into any saved account.
        </div>`;
      return;
    }

    this.renderTagFilterBar(ins.sessions);

    const q = this.ui.searchQuery.trim().toLowerCase();
    const tagFilter = this.ui.activeTagFilter;
    const filtered = ins.sessions.filter((s) => {
      if (tagFilter && !(s.tags || []).includes(tagFilter)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.note && s.note.toLowerCase().includes(q)) ||
        (s.tags && s.tags.some((t) => t.toLowerCase().includes(q)))
      );
    });

    if (filtered.length === 0) {
      listEl.classList.remove("grid-view");
      listEl.innerHTML = q || tagFilter
        ? `<div class="empty-glass"><strong>No matching accounts</strong>Adjust your Spotlight search or tag filter.</div>`
        : `<div class="empty-glass"><strong>No saved accounts yet</strong>Sign into an account and click <em>Save Current</em> to capture cookies, CHIPS, storage &amp; IndexedDB.</div>`;
      return;
    }

    if (ins.viewMode === "grid") {
      listEl.innerHTML = filtered
        .map((s) => this.renderGridTile(s, s.id === ins.activeSessionId))
        .join("");
    } else {
      const pinned = filtered.filter((s) => s.pinned);
      const regular = filtered.filter((s) => !s.pinned);
      let html = "";
      if (pinned.length > 0) {
        html += `<div class="group-label">Pinned</div>`;
        html += pinned
          .map((s) => this.renderSessionCard(s, s.id === ins.activeSessionId))
          .join("");
        if (regular.length > 0) {
          html += `<div class="group-label">Accounts</div>`;
        }
      }
      html += regular
        .map((s) => this.renderSessionCard(s, s.id === ins.activeSessionId))
        .join("");
      listEl.innerHTML = html;
    }

    listEl.querySelectorAll<HTMLElement>("[data-switch-id]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-action]")) return;
        const id = card.getAttribute("data-switch-id");
        if (id) void this.handleSwitch(id);
      });
    });

    listEl.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const action = btn.getAttribute("data-action");
        const id = btn.getAttribute("data-session-id");
        if (!id || !action) return;
        if (action === "pin") void this.handleTogglePin(id);
        else if (action === "private") void this.handleOpenInPrivateWindow(id);
        else if (action === "sync") void this.handleSyncSession(id);
        else if (action === "duplicate") void this.handleDuplicateSession(id);
        else if (action === "inspect") void this.handleInspectSession(id);
        else if (action === "edit") this.openEditModal(id);
        else if (action === "delete") void this.handleDeleteImmediate(id);
      });
    });
  }

  private renderSessionCard(s: SessionMeta, isActive: boolean): string {
    const color = s.color || SESSION_COLORS[0];
    const partText = s.stats.partitionedCookies > 0 ? `+${s.stats.partitionedCookies}P` : "";
    const idbText = s.stats.idbDatabases > 0 ? `${s.stats.idbDatabases} IDB` : "";
    const healthStatus = s.health?.status || "unknown";
    const healthSummary = s.health?.summary || "Session health unknown";
    const tagsHtml = (s.tags || [])
      .map((t) => `<span class="meta-tag-pill">${escapeHtml(t)}</span>`)
      .join("");

    return `
      <div class="session-card ${isActive ? "active" : ""}" data-switch-id="${escapeHtml(s.id)}">
        <div class="card-top">
          <div class="order-avatar" style="background:${escapeHtml(color)}">${s.order}</div>
          <div class="session-body">
            <div class="session-title-row">
              <span class="health-dot health-${escapeHtml(healthStatus)}" title="${escapeHtml(healthSummary)}"></span>
              <span class="session-name">${escapeHtml(s.name)}</span>
              ${isActive ? `<span class="active-dot-badge">Active</span>` : ""}
            </div>
            ${s.note ? `<div class="session-note">${escapeHtml(s.note)}</div>` : ""}
          </div>
        </div>
        <div class="card-bottom">
          <div class="session-meta-row">
            <span class="meta-pill">${s.stats.cookies}${partText} cookies</span>
            ${idbText ? `<span class="meta-pill">${idbText}</span>` : ""}
            <span>${formatRelativeTime(s.lastUsed)}</span>
            ${tagsHtml}
          </div>
          <div class="card-actions">
            <button class="row-btn" data-action="private" data-session-id="${escapeHtml(s.id)}" title="Open side-by-side in Private Window">${ICONS.privateWindow}</button>
            <button class="row-btn ${s.pinned ? "pinned" : ""}" data-action="pin" data-session-id="${escapeHtml(s.id)}" title="${s.pinned ? "Unpin" : "Pin to top"}">${s.pinned ? ICONS.pinFilled : ICONS.pin}</button>
            <button class="row-btn" data-action="sync" data-session-id="${escapeHtml(s.id)}" title="Sync with live browser state">${ICONS.sync}</button>
            <button class="row-btn" data-action="duplicate" data-session-id="${escapeHtml(s.id)}" title="Duplicate session">${ICONS.copy}</button>
            <button class="row-btn" data-action="inspect" data-session-id="${escapeHtml(s.id)}" title="Inspect tokens &amp; storage">${ICONS.inspect}</button>
            <button class="row-btn" data-action="edit" data-session-id="${escapeHtml(s.id)}" title="Edit session">${ICONS.edit}</button>
            <button class="row-btn danger" data-action="delete" data-session-id="${escapeHtml(s.id)}" title="Delete (can Undo)">${ICONS.trash}</button>
          </div>
        </div>
      </div>`;
  }

  private renderGridTile(s: SessionMeta, isActive: boolean): string {
    const color = s.color || SESSION_COLORS[0];
    return `
      <div class="grid-tile ${isActive ? "active" : ""}" data-switch-id="${escapeHtml(s.id)}" title="${escapeHtml(s.name)} · ${s.stats.cookies} cookies">
        <div class="order-avatar" style="background:${escapeHtml(color)}">${s.order}</div>
        <div class="grid-tile-label">${escapeHtml(s.name)}</div>
      </div>`;
  }

  private async loadAndRenderAllSites(): Promise<void> {
    const [vault, trash] = await Promise.all([
      uiApi.getAllSitesVault(),
      uiApi.getTrash()
    ]);
    this.ui.vault = vault;
    this.ui.trash = trash;
    this.renderAllSitesVault();
  }

  private renderAllSitesVault(): void {
    const container = $("allSitesList");
    const q = this.ui.allSitesQuery.trim().toLowerCase();

    const filteredGroups = this.ui.vault
      .map((grp) => {
        const matchingSessions = grp.sessions.filter((s) => {
          if (!q) return true;
          return (
            grp.displayTitle.toLowerCase().includes(q) ||
            grp.domains.some((d) => d.toLowerCase().includes(q)) ||
            s.name.toLowerCase().includes(q) ||
            (s.note && s.note.toLowerCase().includes(q)) ||
            (s.tags && s.tags.some((t) => t.toLowerCase().includes(q)))
          );
        });
        return { ...grp, sessions: matchingSessions };
      })
      .filter((grp) => grp.sessions.length > 0);

    if (filteredGroups.length === 0) {
      container.innerHTML = `
        <div class="empty-glass">
          <strong>Vault is empty</strong>
          Save sessions on any website to access and jump between them globally.
        </div>`;
    } else {
      container.innerHTML = filteredGroups
        .map(
          (grp) => `
          <div class="glass-section">
            <div class="section-head">
              <div>
                <div class="section-title">${escapeHtml(grp.displayTitle)}</div>
                <div class="section-sub">${escapeHtml(grp.domains.slice(0, 3).join(", "))}${grp.domains.length > 3 ? ` +${grp.domains.length - 3}` : ""}</div>
              </div>
              <span class="chip">${grp.sessions.length}</span>
            </div>
            ${grp.sessions
              .map(
                (s) => `
                <div class="vault-session-row" data-jump-id="${escapeHtml(s.id)}">
                  <div class="order-avatar" style="width:26px;height:26px;font-size:11px;background:${escapeHtml(s.color || SESSION_COLORS[0])}">${s.order}</div>
                  <div class="cookie-row-main">
                    <div class="cookie-name" style="font-family:var(--font-sans)">${escapeHtml(s.name)} ${s.id === grp.activeSessionId ? `<span class="active-dot-badge">Active</span>` : ""}</div>
                    <div class="cookie-sub">${s.stats.cookies} cookies · ${formatRelativeTime(s.lastUsed)}</div>
                  </div>
                  <button class="row-btn" data-vault-private-id="${escapeHtml(s.id)}" title="Open side-by-side in Private Window">${ICONS.privateWindow}</button>
                  <span class="icon-inline" title="Jump to tab &amp; switch">${ICONS.arrowUpRight}</span>
                </div>`
              )
              .join("")}
          </div>`
        )
        .join("");

      container.querySelectorAll<HTMLButtonElement>("[data-vault-private-id]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const id = btn.getAttribute("data-vault-private-id");
          if (id) void this.handleOpenInPrivateWindow(id);
        });
      });

      container.querySelectorAll<HTMLElement>("[data-jump-id]").forEach((row) => {
        row.addEventListener("click", (e) => {
          if ((e.target as HTMLElement).closest("[data-vault-private-id]")) return;
          const id = row.getAttribute("data-jump-id");
          if (id) void this.handleJumpAndSwitch(id);
        });
      });
    }

    const trashBox = $("trashBox");
    const trashList = $("trashList");
    if (this.ui.trash.length === 0) {
      trashBox.classList.add("hidden");
    } else {
      trashBox.classList.remove("hidden");
      trashList.innerHTML = this.ui.trash
        .map(
          (entry) => `
          <div class="trash-row">
            <div class="cookie-row-main">
              <div class="cookie-name" style="font-family:var(--font-sans)">${escapeHtml(entry.meta.name)}</div>
              <div class="cookie-sub">${escapeHtml(entry.meta.domains[0] || entry.meta.siteKey)} · deleted ${formatRelativeTime(entry.deletedAt)}</div>
            </div>
            <button class="capsule-btn capsule-glass capsule-xs" data-restore-trash="${escapeHtml(entry.meta.id)}">${ICONS.undo} Restore</button>
          </div>`
        )
        .join("");

      trashList.querySelectorAll<HTMLButtonElement>("[data-restore-trash]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.getAttribute("data-restore-trash");
          if (!id) return;
          const restored = await uiApi.restoreFromTrash(id);
          this.showToast(`Restored "${restored.name}"`, "success");
          await this.refresh();
        });
      });
    }
  }

  private async loadAndRenderTools(): Promise<void> {
    if (this.ui.tabId === null) return;
    this.ui.liveTools = await uiApi.getLiveTools(this.ui.tabId);
    this.renderTools();
  }

  private renderTools(): void {
    const tools = this.ui.liveTools;
    const cookiesList = $("liveCookiesList");
    const jwtsList = $("liveJwtsList");
    if (!tools || !tools.supported) {
      $("toolsSiteSub").textContent = "Open an http/https site to inspect live cookies & JWTs";
      cookiesList.innerHTML = `<div class="section-sub">No active website detected.</div>`;
      jwtsList.innerHTML = `<div class="section-sub">No active website detected.</div>`;
      return;
    }

    $("toolsSiteSub").textContent = `${tools.hostname} · ${tools.protectedRules.length} shielded rule(s)`;

    const q = this.ui.cookieQuery.trim().toLowerCase();
    const filteredCookies = tools.cookies.filter(
      (c) =>
        !q ||
        c.name.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q)
    );

    if (filteredCookies.length === 0) {
      cookiesList.innerHTML = `<div class="section-sub">No cookies found in scope.</div>`;
    } else {
      cookiesList.innerHTML = filteredCookies
        .map((c) => {
          const flags = [
            c.httpOnly ? "HttpOnly" : "",
            c.secure ? "Secure" : "",
            c.partitionKey?.topLevelSite ? "CHIPS" : ""
          ]
            .filter(Boolean)
            .join(" · ");
          return `
            <div class="cookie-row">
              <div class="cookie-row-main">
                <div class="cookie-name" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</div>
                <div class="cookie-sub">${escapeHtml(c.domain)} ${flags ? `· ${escapeHtml(flags)}` : ""}</div>
              </div>
              <button class="row-btn ${c.isProtected ? "pinned" : ""}" data-shield-domain="${escapeHtml(c.domain)}" data-shield-name="${escapeHtml(c.name)}" title="${c.isProtected ? "Protected by Shield Lock (click to unlock)" : "Protect cookie from Clean & Switch"}">
                ${c.isProtected ? ICONS.shieldCheck : ICONS.shield}
              </button>
            </div>`;
        })
        .join("");

      cookiesList.querySelectorAll<HTMLButtonElement>("[data-shield-name]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const dom = btn.getAttribute("data-shield-domain") || "";
          const name = btn.getAttribute("data-shield-name") || "";
          const res = await uiApi.toggleProtectedCookie(dom, name);
          this.showToast(
            res.protected ? `Shield locked "${name}"` : `Unlocked "${name}"`,
            "success"
          );
          await this.loadAndRenderTools();
        });
      });
    }

    if (tools.jwts.length === 0) {
      jwtsList.innerHTML = `<div class="section-sub">No JWT tokens detected in live cookies or localStorage.</div>`;
    } else {
      jwtsList.innerHTML = tools.jwts
        .map(
          (j) => `
          <div class="jwt-card">
            <div class="section-head">
              <span class="cookie-name">${escapeHtml(j.key)}</span>
              <span class="pill-badge ${j.isExpired ? "pill-incognito" : ""}" style="${!j.isExpired ? "background:var(--green-soft);color:var(--green)" : ""}">${j.isExpired ? "Expired" : j.exp ? `Exp: ${escapeHtml(formatEpochDate(j.exp))}` : "Valid"}</span>
            </div>
            <div class="cookie-sub">${escapeHtml(j.source)}${j.email ? ` · ${escapeHtml(j.email)}` : j.sub ? ` · sub: ${escapeHtml(j.sub)}` : ""}</div>
            <pre class="jwt-pre">${escapeHtml(JSON.stringify(j.payload, null, 2))}</pre>
          </div>`
        )
        .join("");
    }
  }

  private renderColorPicker(): void {
    const picker = $("formColorPicker");
    picker.innerHTML = SESSION_COLORS.map(
      (c) =>
        `<button type="button" class="color-dot ${c === this.ui.selectedColor ? "selected" : ""}" data-color="${c}" style="background:${c}"></button>`
    ).join("");
    picker.querySelectorAll<HTMLButtonElement>(".color-dot").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = btn.getAttribute("data-color");
        if (c) {
          this.ui.selectedColor = c;
          this.renderColorPicker();
        }
      });
    });
  }

  private openSaveModal(): void {
    const ins = this.ui.inspection;
    if (!ins || !ins.supported) return;
    this.ui.editingSessionId = null;
    const nextOrder =
      ins.sessions.length > 0
        ? Math.max(...ins.sessions.map((s) => s.order || 0)) + 1
        : 1;
    this.ui.selectedColor =
      SESSION_COLORS[ins.sessions.length % SESSION_COLORS.length];

    $("sessionFormTitle").textContent = "Save Current Session";
    $<HTMLInputElement>("formSessionName").value =
      ins.suggestedName || `Account ${nextOrder}`;
    $<HTMLInputElement>("formSessionOrder").value = String(nextOrder);
    $<HTMLInputElement>("formSessionTags").value = "";
    $<HTMLInputElement>("formSessionNote").value = "";
    $<HTMLInputElement>("formSessionPinned").checked = false;
    $("formReplaceBtn").classList.add("hidden");
    $("formSubmitBtn").textContent = "Save";
    this.renderColorPicker();
    this.openModal("sessionFormModal");
    $<HTMLInputElement>("formSessionName").select();
  }

  private openEditModal(sessionId: string): void {
    const s = this.ui.inspection?.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    this.ui.editingSessionId = sessionId;
    this.ui.selectedColor = s.color || SESSION_COLORS[0];

    $("sessionFormTitle").textContent = "Edit Session";
    $<HTMLInputElement>("formSessionName").value = s.name;
    $<HTMLInputElement>("formSessionOrder").value = String(s.order);
    $<HTMLInputElement>("formSessionTags").value = (s.tags || []).join(", ");
    $<HTMLInputElement>("formSessionNote").value = s.note || "";
    $<HTMLInputElement>("formSessionPinned").checked = Boolean(s.pinned);
    $("formReplaceBtn").classList.remove("hidden");
    $("formSubmitBtn").textContent = "Save Changes";
    this.renderColorPicker();
    this.openModal("sessionFormModal");
  }

  private async handleFormSubmit(): Promise<void> {
    if (this.isBusy || this.ui.tabId === null) return;
    const name = $<HTMLInputElement>("formSessionName").value.trim() || "Unnamed Session";
    const order = Math.max(
      1,
      parseInt($<HTMLInputElement>("formSessionOrder").value, 10) || 1
    );
    const note = $<HTMLInputElement>("formSessionNote").value.trim();
    const pinned = $<HTMLInputElement>("formSessionPinned").checked;
    const tags = $<HTMLInputElement>("formSessionTags")
      .value.split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    this.closeModal("sessionFormModal");
    this.setLoading(
      true,
      this.ui.editingSessionId ? "Updating session…" : "Capturing cookies, storage & IndexedDB…"
    );

    try {
      if (this.ui.editingSessionId) {
        await uiApi.updateSessionMeta({
          sessionId: this.ui.editingSessionId,
          name,
          order,
          note,
          color: this.ui.selectedColor,
          pinned,
          tags
        });
        this.showToast(`Updated "${name}"`, "success");
      } else {
        const meta = await uiApi.saveCurrentSession({
          tabId: this.ui.tabId,
          name,
          order,
          note,
          color: this.ui.selectedColor,
          pinned,
          tags
        });
        this.showToast(
          `Saved "${meta.name}" · ${meta.stats.cookies} cookies, ${meta.stats.idbDatabases} IDB`,
          "success"
        );
      }
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private async handleReplaceSession(): Promise<void> {
    if (!this.ui.editingSessionId || this.ui.tabId === null) return;
    const id = this.ui.editingSessionId;
    this.closeModal("sessionFormModal");
    await this.handleSyncSession(id);
  }

  private async handleSyncSession(sessionId: string): Promise<void> {
    if (this.isBusy || this.ui.tabId === null) return;
    this.setLoading(true, "Syncing live cookies & storage…");
    try {
      const updated = await uiApi.syncActiveSession(this.ui.tabId, sessionId);
      this.showToast(
        `Synced "${updated.name}" · ${updated.stats.cookies} cookies`,
        "success"
      );
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private async handleTogglePin(sessionId: string): Promise<void> {
    const updated = await uiApi.togglePinSession(sessionId);
    this.showToast(
      updated.pinned ? `Pinned "${updated.name}"` : `Unpinned "${updated.name}"`,
      "success"
    );
    await this.refresh();
  }

  private async handleDuplicateSession(sessionId: string): Promise<void> {
    const clone = await uiApi.duplicateSession(sessionId);
    this.showToast(`Duplicated as "${clone.name}"`, "success");
    await this.refresh();
  }

  private async handleDeleteImmediate(sessionId: string): Promise<void> {
    const s = this.ui.inspection?.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    await uiApi.deleteSession(sessionId);
    await this.refresh();
    this.showToast(`Deleted "${s.name}"`, "success", async () => {
      const restored = await uiApi.restoreFromTrash(sessionId);
      this.showToast(`Restored "${restored.name}"`, "success");
      await this.refresh();
    });
  }

  private async handleSwitch(sessionId: string): Promise<void> {
    if (this.isBusy || this.ui.tabId === null) return;
    const target = this.ui.inspection?.sessions.find((s) => s.id === sessionId);
    this.setLoading(true, `Switching to ${target?.name || "session"}…`);
    try {
      const report = await uiApi.switchSession(sessionId, this.ui.tabId);
      const parts = [
        `Switched to "${report.sessionName}"`,
        `${report.restoredCookies} cookies`,
        `${report.restoredIdbDatabases} IDB`
      ];
      if (report.autoSavedPrevious && report.autoSavedSessionName) {
        parts.push(`auto-saved "${report.autoSavedSessionName}"`);
      }
      if (report.warnings.length > 0) {
        this.showToast(`${parts.join(" · ")} (${report.warnings.length} warnings)`, "warning");
      } else {
        this.showToast(parts.join(" · "), "success");
      }
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private async handleOpenInPrivateWindow(sessionId: string): Promise<void> {
    if (this.isBusy) return;
    const target =
      this.ui.inspection?.sessions.find((s) => s.id === sessionId) ||
      this.ui.vault.flatMap((g) => g.sessions).find((s) => s.id === sessionId);
    this.setLoading(true, `Opening ${target?.name || "session"} in Private Window…`);
    try {
      const report = await uiApi.openInPrivateWindow(
        sessionId,
        this.ui.tabId !== null ? this.ui.tabId : undefined
      );
      if (report.needsIncognitoPermission) {
        this.pendingPrivateSessionId = sessionId;
        this.pendingIncognitoSettingsUrl =
          report.extensionSettingsUrl || `chrome://extensions/?id=${chrome.runtime.id}`;
        this.openModal("incognitoGuideModal");
        return;
      }

      const parts = [
        `Opened "${report.sessionName}" in Private Window`,
        `${report.restoredCookies} cookies`
      ];
      if (report.restoredIdbDatabases > 0) {
        parts.push(`${report.restoredIdbDatabases} IDB`);
      }
      if (report.warnings.length > 0) {
        this.showToast(`${parts.join(" · ")} (${report.warnings.length} warnings)`, "warning");
      } else {
        this.showToast(parts.join(" · "), "success");
      }
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private async handleQuickSwap(): Promise<void> {
    if (this.isBusy || this.ui.tabId === null) return;
    this.setLoading(true, "Swapping to previous account…");
    try {
      const report = await uiApi.quickSwapPrevious(this.ui.tabId);
      this.showToast(`Swapped to "${report.sessionName}"`, "success");
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private async handleJumpAndSwitch(sessionId: string): Promise<void> {
    if (this.isBusy) return;
    this.setLoading(true, "Opening site & switching session…");
    try {
      const report = await uiApi.jumpAndSwitchSession(sessionId, this.ui.windowId);
      this.showToast(`Switched to "${report.sessionName}"`, "success");
      await this.switchMainTab("site");
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private openNewCleanConfirm(): void {
    const autoSave = this.ui.inspection?.settings.autoSaveBeforeSwitch;
    $("confirmTitle").textContent = "Clean Slate Session";
    $("confirmMessage").textContent = autoSave
      ? "Auto-save active session (if any) and wipe unprotected cookies, storage & IndexedDB for this scope?"
      : "Wipe unprotected cookies, storage, Cache Storage, Service Workers & IndexedDB for this scope?";
    $("clearOptionWrap").classList.add("hidden");
    const btn = $<HTMLButtonElement>("confirmActionBtn");
    btn.textContent = "Start Clean Slate";
    btn.className = "capsule-btn capsule-primary capsule-sm";

    this.ui.confirmAction = async () => {
      if (this.ui.tabId === null) return;
      this.closeModal("confirmModal");
      this.setLoading(true, "Isolating clean slate session…");
      try {
        const res = await uiApi.createCleanSession(this.ui.tabId);
        const msg = res.autoSavedPrevious
          ? "Auto-saved previous session & cleared site data"
          : "Started clean slate session";
        this.showToast(
          res.protectedSkippedCount > 0
            ? `${msg} (${res.protectedSkippedCount} protected cookie kept)`
            : msg,
          "success"
        );
        await this.refresh();
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : String(err), "error");
      } finally {
        this.setLoading(false);
      }
    };
    this.openModal("confirmModal");
  }

  private openClearSessionsConfirm(): void {
    $("menuDropdown").classList.remove("show");
    $("confirmTitle").textContent = "Clear Saved Sessions";
    $("confirmMessage").textContent =
      "Choose which saved sessions to remove. Live site data will also be wiped.";
    $("clearOptionWrap").classList.remove("hidden");
    const btn = $<HTMLButtonElement>("confirmActionBtn");
    btn.textContent = "Clear Sessions";
    btn.className = "capsule-btn capsule-danger capsule-sm";

    this.ui.confirmAction = async () => {
      if (this.ui.tabId === null) return;
      const option = $<HTMLSelectElement>("clearScopeSelect").value === "all" ? "all" : "current";
      this.closeModal("confirmModal");
      this.setLoading(true, "Clearing saved sessions…");
      try {
        await uiApi.clearSessions(option, this.ui.tabId);
        this.showToast(
          option === "all" ? "Cleared all sessions" : "Cleared sessions for this site",
          "success"
        );
        await this.refresh();
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : String(err), "error");
      } finally {
        this.setLoading(false);
      }
    };
    this.openModal("confirmModal");
  }

  private async handleInspectSession(sessionId: string): Promise<void> {
    try {
      const details = await uiApi.getSessionDetails(sessionId);
      const m = details.meta;
      $("inspectorTitle").textContent = `Inspect: ${m.name}`;

      const domainRows = Object.entries(details.payloadSummary.cookieDomains)
        .map(([d, count]) => `<div><code>${escapeHtml(d)}</code>: ${count}</div>`)
        .join("");

      const originRows = details.payloadSummary.originBreakdown
        .map((o) => {
          const idbs = o.idbDatabases
            .map((db) => `${escapeHtml(db.name)} v${db.version} (${db.records} rec)`)
            .join(", ");
          return `
            <div class="glass-section">
              <div class="section-title">${escapeHtml(o.origin)}</div>
              <div class="inspect-list">
                <div>localStorage: ${o.localStorageKeys} · sessionStorage: ${o.sessionStorageKeys}</div>
                <div>IndexedDB: ${idbs || "None"}</div>
                ${
                  o.skippedIdbDatabases.length > 0
                    ? `<div class="danger-text">Skipped IDBs: ${escapeHtml(o.skippedIdbDatabases.join(", "))}</div>`
                    : ""
                }
              </div>
            </div>`;
        })
        .join("");

      const jwtsHtml =
        details.payloadSummary.jwts.length > 0
          ? `<div class="glass-section">
              <div class="section-title">JWT Claims (${details.payloadSummary.jwts.length})</div>
              ${details.payloadSummary.jwts
                .map(
                  (j) =>
                    `<div class="inspect-list"><div><strong>${escapeHtml(j.key)}</strong> (${escapeHtml(j.source)})${j.email ? ` — ${escapeHtml(j.email)}` : ""}</div></div>`
                )
                .join("")}
            </div>`
          : "";

      $("inspectorBody").innerHTML = `
        <div class="inspect-grid">
          <div class="inspect-kv"><div class="inspect-k">Scope</div><div class="inspect-v">${escapeHtml(m.scopeMode)}</div></div>
          <div class="inspect-kv"><div class="inspect-k">Health</div><div class="inspect-v">${escapeHtml(m.health?.summary || "Unknown")}</div></div>
          <div class="inspect-kv"><div class="inspect-k">Cookies (CHIPS / HttpOnly)</div><div class="inspect-v">${m.stats.cookies} (${m.stats.partitionedCookies}P / ${m.stats.httpOnlyCookies}H)</div></div>
          <div class="inspect-kv"><div class="inspect-k">IndexedDBs (Records)</div><div class="inspect-v">${m.stats.idbDatabases} (${m.stats.idbRecords})</div></div>
        </div>
        <div class="glass-section">
          <div class="section-title">Cookie Domains</div>
          <div class="inspect-list">${domainRows || "No cookies stored"}</div>
        </div>
        ${originRows}
        ${jwtsHtml}
        <div class="glass-section">
          <div class="section-title">Export This Session's Cookies</div>
          <div class="dev-export-grid">
            <button class="capsule-btn capsule-glass capsule-xs" data-inspect-export="json">JSON</button>
            <button class="capsule-btn capsule-glass capsule-xs" data-inspect-export="netscape">Netscape</button>
            <button class="capsule-btn capsule-glass capsule-xs" data-inspect-export="header">Header</button>
            <button class="capsule-btn capsule-glass capsule-xs" data-inspect-export="playwright">Playwright</button>
          </div>
        </div>
        <div class="inspect-list">
          <div>Last synced: ${new Date(m.lastSyncedAt).toLocaleString()}</div>
          ${m.landingUrl ? `<div>Landing URL: <code>${escapeHtml(m.landingUrl)}</code></div>` : ""}
        </div>`;

      $("inspectorBody")
        .querySelectorAll<HTMLButtonElement>("[data-inspect-export]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const fmt = (btn.getAttribute("data-inspect-export") || "json") as CookieExportFormat;
            void this.handleCopyCookieFormat(fmt, m.id);
          });
        });

      this.openModal("inspectorModal");
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async handleCopyCookieFormat(
    format: CookieExportFormat,
    sessionId?: string
  ): Promise<void> {
    if (this.ui.tabId === null) return;
    try {
      const res = await uiApi.exportCookiesFormat(this.ui.tabId, format, sessionId);
      await navigator.clipboard.writeText(res.content);
      this.showToast(`Copied ${res.count} cookies (${format.toUpperCase()})`, "success");
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async handleRawCookieImport(): Promise<void> {
    if (this.ui.tabId === null) return;
    const rawText = $<HTMLTextAreaElement>("rawCookieImportInput").value.trim();
    const saveAsName = $<HTMLInputElement>("rawImportSaveName").value.trim();
    if (!rawText) {
      this.showToast("Paste JSON, Netscape cookies.txt, or Cookie header first.", "warning");
      return;
    }
    this.setLoading(true, "Importing cookies into active tab…");
    try {
      const res = await uiApi.importRawCookies(this.ui.tabId, rawText, saveAsName || undefined);
      $<HTMLTextAreaElement>("rawCookieImportInput").value = "";
      $<HTMLInputElement>("rawImportSaveName").value = "";
      this.showToast(
        res.savedSession
          ? `Imported ${res.restored} cookies & saved "${res.savedSession.name}"`
          : `Imported ${res.restored} cookies into active tab`,
        "success"
      );
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this.setLoading(false);
    }
  }

  private openScopeModal(): void {
    const ins = this.ui.inspection;
    if (!ins) return;

    $("currentSiteScopeSection").classList.toggle("hidden", !ins.supported);
    $("groupEditorBox").classList.add("hidden");

    if (ins.supported) {
      $("scopeSiteLabel").textContent = ins.rootDomain;
      const matchingGroup = findMatchingSiteGroup(ins.hostname, ins.siteGroups);
      const groupWrap = $("scopeOptGroupWrap");
      const groupInput = groupWrap.querySelector("input") as HTMLInputElement;

      if (matchingGroup) {
        groupWrap.classList.remove("hidden");
        groupInput.disabled = false;
        $("scopeGroupNameTag").textContent = matchingGroup.name;
      } else {
        groupWrap.classList.add("hidden");
        groupInput.disabled = true;
      }

      document
        .querySelectorAll<HTMLInputElement>('input[name="scopeMode"]')
        .forEach((radio) => {
          radio.checked = radio.value === ins.scopeMode;
        });
    }

    this.renderSiteGroupsList();
    this.openModal("scopeModal");
  }

  private renderSiteGroupsList(): void {
    const ins = this.ui.inspection;
    if (!ins) return;
    const container = $("siteGroupsList");

    container.innerHTML = ins.siteGroups
      .map(
        (g) => `
        <div class="group-row">
          <div class="group-info">
            <div class="group-name">${escapeHtml(g.name)} ${g.builtIn ? `<span class="mini-tag">Preset</span>` : ""}</div>
            <div class="group-domains" title="${escapeHtml(g.domains.join(", "))}">${escapeHtml(g.domains.join(", "))}</div>
          </div>
          <div class="group-controls">
            <input type="checkbox" class="mac-switch" data-toggle-group="${escapeHtml(g.id)}" ${g.enabled ? "checked" : ""} />
            <button class="capsule-btn capsule-glass capsule-xs" data-edit-group="${escapeHtml(g.id)}">Edit</button>
            ${!g.builtIn ? `<button class="row-btn danger" data-del-group="${escapeHtml(g.id)}">${ICONS.trash}</button>` : ""}
          </div>
        </div>`
      )
      .join("");

    container.querySelectorAll<HTMLInputElement>("[data-toggle-group]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        const id = cb.getAttribute("data-toggle-group");
        const grp = this.ui.inspection?.siteGroups.find((x) => x.id === id);
        if (!grp) return;
        await uiApi.saveSiteGroup({ ...grp, enabled: cb.checked });
        await this.refresh();
        this.renderSiteGroupsList();
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-edit-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-edit-group");
        const grp = this.ui.inspection?.siteGroups.find((x) => x.id === id);
        if (grp) this.openGroupEditor(grp);
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-del-group]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-del-group");
        if (!id) return;
        await uiApi.deleteSiteGroup(id);
        await this.refresh();
        this.renderSiteGroupsList();
      });
    });
  }

  private openGroupEditor(group?: SiteGroup): void {
    $("groupEditorBox").classList.remove("hidden");
    $("groupEditorTitle").textContent = group ? `Edit "${group.name}"` : "New Site Group";
    $<HTMLInputElement>("editGroupId").value = group?.id || "";
    $<HTMLInputElement>("editGroupName").value = group?.name || "";
    $<HTMLTextAreaElement>("editGroupDomains").value = group
      ? group.domains.join(", ")
      : "";
  }

  private async handleSaveGroupEditor(): Promise<void> {
    const id = $<HTMLInputElement>("editGroupId").value.trim();
    const name = $<HTMLInputElement>("editGroupName").value.trim();
    const rawDomains = $<HTMLTextAreaElement>("editGroupDomains").value;
    const domains = rawDomains
      .split(/[\n,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!name || domains.length === 0) {
      this.showToast("Group name and at least one domain are required.", "warning");
      return;
    }

    const existing = this.ui.inspection?.siteGroups.find((g) => g.id === id);
    await uiApi.saveSiteGroup({
      id: id || `custom-${Date.now()}`,
      name,
      domains,
      enabled: existing ? existing.enabled : true,
      builtIn: existing?.builtIn
    });
    $("groupEditorBox").classList.add("hidden");
    await this.refresh();
    this.openScopeModal();
  }

  private renderUpdateBanner(): void {
    const state = this.ui.inspection?.updateState;
    const banner = $("updateBanner");
    if (
      state &&
      state.hasUpdate &&
      state.latestVersion &&
      state.dismissedVersion !== state.latestVersion
    ) {
      $("updateBannerText").textContent = `Update v${state.latestVersion} available`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }

  private renderUpdateModalContent(state: UpdateCheckState | null, checking = false): void {
    const body = $("updateModalBody");
    const dlBtn = $<HTMLButtonElement>("updateDownloadZipBtn");
    const relBtn = $<HTMLButtonElement>("updateOpenReleaseBtn");
    const closeBtn = $<HTMLButtonElement>("updateCloseBtn");

    if (checking) {
      body.innerHTML = `<div class="section-sub">Checking GitHub Releases…</div>`;
      dlBtn.classList.add("hidden");
      relBtn.classList.add("hidden");
      closeBtn.classList.remove("hidden");
      return;
    }

    if (!state) {
      body.innerHTML = `<div class="section-sub">Click "Check Again" to query GitHub Releases.</div>`;
      dlBtn.classList.add("hidden");
      relBtn.classList.add("hidden");
      closeBtn.classList.remove("hidden");
      return;
    }

    const statusBadge = state.error
      ? `<span class="pill-badge pill-incognito">Check Notice</span>`
      : state.hasUpdate
        ? `<span class="active-dot-badge">Update Available</span>`
        : `<span class="active-dot-badge">Up to Date</span>`;

    const notesHtml = state.releaseNotes
      ? `<div class="release-notes-box">${escapeHtml(state.releaseNotes)}</div>`
      : "";

    const instructionsHtml = state.hasUpdate
      ? `<div class="glass-section">
           <div class="section-title">How to apply OTA update (Unpacked Chrome)</div>
           <ol class="about-list">
             <li>Click <strong>Download ZIP</strong> and extract over your extension folder.</li>
             <li>Open <code>chrome://extensions</code> and click the <strong>Reload</strong> icon on Session Switcher Pro.</li>
             <li>All saved sessions &amp; settings stay preserved automatically.</li>
           </ol>
         </div>`
      : "";

    body.innerHTML = `
      <div class="inspect-grid">
        <div class="inspect-kv"><div class="inspect-k">Installed</div><div class="inspect-v">v${escapeHtml(state.currentVersion)}</div></div>
        <div class="inspect-kv"><div class="inspect-k">Latest on GitHub</div><div class="inspect-v">v${escapeHtml(state.latestVersion)}</div></div>
      </div>
      <div class="section-head">
        <span class="section-sub">Repo: <code>${escapeHtml(state.repo)}</code></span>
        ${statusBadge}
      </div>
      ${state.error ? `<div class="section-sub danger-text">${escapeHtml(state.error)}</div>` : ""}
      ${notesHtml}
      ${instructionsHtml}
      <div class="section-sub">Last checked: ${escapeHtml(formatRelativeTime(state.checkedAt))}</div>`;

    if (state.releaseUrl) {
      relBtn.classList.remove("hidden");
      relBtn.onclick = () => {
        chrome.tabs.create({ url: state.releaseUrl }).catch(() => {});
      };
    } else {
      relBtn.classList.add("hidden");
    }

    if (state.hasUpdate && state.zipDownloadUrl) {
      dlBtn.classList.remove("hidden");
      closeBtn.classList.add("hidden");
      dlBtn.onclick = () => {
        chrome.tabs.create({ url: state.zipDownloadUrl }).catch(() => {});
      };
    } else {
      dlBtn.classList.add("hidden");
      closeBtn.classList.remove("hidden");
    }
  }

  private async openUpdateModalAndCheck(forceCheck = true, repoOverride?: string): Promise<void> {
    this.openModal("updateModal");
    if (!forceCheck && this.ui.inspection?.updateState) {
      this.renderUpdateModalContent(this.ui.inspection.updateState, false);
      return;
    }
    this.renderUpdateModalContent(null, true);
    try {
      const state = await uiApi.checkForUpdates(repoOverride);
      if (this.ui.inspection) {
        this.ui.inspection.updateState = state;
      }
      this.renderUpdateBanner();
      this.renderUpdateModalContent(state, false);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private openSettingsModal(): void {
    const s = this.ui.inspection?.settings;
    if (!s) return;
    $<HTMLSelectElement>("setOpenMode").value = s.openMode || "sidepanel";
    $<HTMLSelectElement>("setTheme").value = s.theme;
    $<HTMLSelectElement>("setNavMode").value = s.navigationMode;
    $<HTMLInputElement>("setAutoSave").checked = s.autoSaveBeforeSwitch;
    $<HTMLInputElement>("setCaptureIdb").checked = s.captureIndexedDB;
    $<HTMLInputElement>("setParkAllTabs").checked = s.parkAllMatchingTabs;
    $<HTMLInputElement>("setClearSW").checked = s.clearCachesAndSW;
    $<HTMLInputElement>("setMaxIdbDb").value = String(s.maxIdbDbSizeMB);
    $<HTMLInputElement>("setMaxIdbTotal").value = String(s.maxIdbTotalSizeMB);
    $<HTMLInputElement>("setAutoCheckUpdates").checked = s.autoCheckUpdates !== false;
    $<HTMLInputElement>("setUpdateRepo").value = s.updateRepo || DEFAULT_UPDATE_REPO;
    this.openModal("settingsModal");
  }

  private async handleSaveSettings(): Promise<void> {
    const nextOpenMode = $<HTMLSelectElement>("setOpenMode").value as OpenMode;
    const updated = await uiApi.updateSettings({
      openMode: nextOpenMode,
      theme: $<HTMLSelectElement>("setTheme").value as ThemeMode,
      navigationMode: $<HTMLSelectElement>("setNavMode").value as NavigationMode,
      autoSaveBeforeSwitch: $<HTMLInputElement>("setAutoSave").checked,
      captureIndexedDB: $<HTMLInputElement>("setCaptureIdb").checked,
      parkAllMatchingTabs: $<HTMLInputElement>("setParkAllTabs").checked,
      clearCachesAndSW: $<HTMLInputElement>("setClearSW").checked,
      maxIdbDbSizeMB: Math.max(
        1,
        parseInt($<HTMLInputElement>("setMaxIdbDb").value, 10) || 15
      ),
      maxIdbTotalSizeMB: Math.max(
        1,
        parseInt($<HTMLInputElement>("setMaxIdbTotal").value, 10) || 30
      ),
      autoCheckUpdates: $<HTMLInputElement>("setAutoCheckUpdates").checked,
      updateRepo: $<HTMLInputElement>("setUpdateRepo").value.trim() || DEFAULT_UPDATE_REPO
    });
    this.applyTheme(updated.theme);
    this.closeModal("settingsModal");
    this.showToast(
      `Preferences saved (Toolbar opens ${updated.openMode === "sidepanel" ? "Side Panel" : "Popup"})`,
      "success"
    );
    await this.refresh();
  }

  private async handleExport(): Promise<void> {
    const option =
      $<HTMLSelectElement>("exportScopeSelect").value === "current" ? "current" : "all";
    const passphrase = $<HTMLInputElement>("exportPassphrase").value;
    try {
      const res = await uiApi.exportSessions({
        option,
        siteKey: this.ui.inspection?.siteKey,
        passphrase: passphrase || undefined
      });
      const blob = new Blob([res.content], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 0);
      this.closeModal("exportImportModal");
      this.showToast(
        res.encrypted ? "Exported AES-256-GCM encrypted backup" : "Exported JSON backup",
        "success"
      );
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async handleImport(): Promise<void> {
    if (!this.ui.pendingImportText) return;
    const passphrase = $<HTMLInputElement>("importPassphrase").value;
    try {
      const res = await uiApi.importSessions({
        jsonText: this.ui.pendingImportText,
        passphrase: passphrase || undefined
      });
      if (res.needsPassphrase) {
        this.showToast("Encrypted backup — enter passphrase and click Import.", "warning");
        $<HTMLInputElement>("importPassphrase").focus();
        return;
      }
      this.closeModal("exportImportModal");
      this.showToast(`Imported ${res.importedCount} session(s)`, "success");
      await this.refresh();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private bindEvents(): void {
    // Segmented control tabs
    document.querySelectorAll<HTMLButtonElement>(".seg-btn[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = (btn.getAttribute("data-tab") || "site") as MainTab;
        void this.switchMainTab(tab);
      });
    });

    $("saveBtn").addEventListener("click", () => this.openSaveModal());
    $("newSessionBtn").addEventListener("click", () => this.openNewCleanConfirm());
    $("quickSwapBtn").addEventListener("click", () => void this.handleQuickSwap());
    $("driftSyncPill").addEventListener("click", () => {
      const activeId = this.ui.inspection?.activeSessionId;
      if (activeId) void this.handleSyncSession(activeId);
    });

    // Synchronous user-gesture sidePanel.open() from Popup!
    $("dockSidebarBtn").addEventListener("click", () => {
      const winId = this.ui.windowId;
      if (winId > 0 && chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
        chrome.sidePanel
          .open({ windowId: winId })
          .then(() => window.close())
          .catch((err) => this.showToast(String(err), "error"));
      }
    });

    $("viewModeBtn").addEventListener("click", async () => {
      if (!this.ui.inspection) return;
      const nextMode = this.ui.inspection.viewMode === "grid" ? "list" : "grid";
      await uiApi.setViewMode(nextMode);
      await this.refresh();
    });

    $("settingsBtn").addEventListener("click", () => this.openSettingsModal());
    $("scopePillBtn").addEventListener("click", () => this.openScopeModal());
    $("manageGroupsBtn").addEventListener("click", () => {
      $("menuDropdown").classList.remove("show");
      this.openScopeModal();
    });
    $("exportImportBtn").addEventListener("click", () => {
      $("menuDropdown").classList.remove("show");
      $<HTMLInputElement>("exportPassphrase").value = "";
      $<HTMLInputElement>("importPassphrase").value = "";
      $<HTMLInputElement>("importFileInput").value = "";
      $<HTMLButtonElement>("confirmImportBtn").disabled = true;
      this.ui.pendingImportText = null;
      this.openModal("exportImportModal");
    });
    $("clearSessionsBtn").addEventListener("click", () => this.openClearSessionsConfirm());
    $("checkUpdatesMenuBtn").addEventListener("click", () => {
      $("menuDropdown").classList.remove("show");
      void this.openUpdateModalAndCheck(true);
    });
    $("aboutBtn").addEventListener("click", () => {
      $("menuDropdown").classList.remove("show");
      this.openModal("aboutModal");
    });
    $("aboutCheckUpdateBtn").addEventListener("click", () => {
      this.closeModal("aboutModal");
      void this.openUpdateModalAndCheck(true);
    });
    $("settingsCheckUpdateBtn").addEventListener("click", () => {
      const repoVal = $<HTMLInputElement>("setUpdateRepo").value.trim() || DEFAULT_UPDATE_REPO;
      this.closeModal("settingsModal");
      void this.openUpdateModalAndCheck(true, repoVal);
    });
    $("updateCheckAgainBtn").addEventListener("click", () => {
      void this.openUpdateModalAndCheck(true);
    });
    $("updateBannerOpenBtn").addEventListener("click", () => {
      void this.openUpdateModalAndCheck(false);
    });
    $("updateBannerDismissBtn").addEventListener("click", async () => {
      const latest = this.ui.inspection?.updateState?.latestVersion;
      $("updateBanner").classList.add("hidden");
      if (latest) {
        await uiApi.dismissUpdate(latest);
      }
    });

    $("incognitoOpenSettingsBtn").addEventListener("click", () => {
      const url =
        this.pendingIncognitoSettingsUrl || `chrome://extensions/?id=${chrome.runtime.id}`;
      chrome.tabs.create({ url }).catch(() => {});
    });
    $("incognitoRetryBtn").addEventListener("click", () => {
      this.closeModal("incognitoGuideModal");
      if (this.pendingPrivateSessionId) {
        void this.handleOpenInPrivateWindow(this.pendingPrivateSessionId);
      }
    });

    $("menuBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      $("menuDropdown").classList.toggle("show");
    });
    document.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest(".menu-wrap")) {
        $("menuDropdown").classList.remove("show");
      }
    });

    $("toastUndoBtn").addEventListener("click", async () => {
      if (this.ui.undoAction) {
        const fn = this.ui.undoAction;
        this.ui.undoAction = null;
        await fn();
      }
    });
    $("toastCloseBtn").addEventListener("click", () => {
      $("toastBanner").classList.add("hidden");
      this.ui.undoAction = null;
    });

    $<HTMLInputElement>("searchInput").addEventListener("input", (e) => {
      this.ui.searchQuery = (e.target as HTMLInputElement).value;
      this.renderSessions();
    });

    $<HTMLInputElement>("allSitesSearchInput").addEventListener("input", (e) => {
      this.ui.allSitesQuery = (e.target as HTMLInputElement).value;
      this.renderAllSitesVault();
    });

    $<HTMLInputElement>("cookieFilterInput").addEventListener("input", (e) => {
      this.ui.cookieQuery = (e.target as HTMLInputElement).value;
      this.renderTools();
    });

    $("emptyTrashBtn").addEventListener("click", async () => {
      await uiApi.emptyTrash();
      await this.loadAndRenderAllSites();
    });

    $("refreshToolsBtn").addEventListener("click", () => void this.loadAndRenderTools());
    document.querySelectorAll<HTMLButtonElement>("[data-dev-export]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fmt = (btn.getAttribute("data-dev-export") || "json") as CookieExportFormat;
        void this.handleCopyCookieFormat(fmt);
      });
    });
    $("rawCookieImportBtn").addEventListener("click", () => void this.handleRawCookieImport());

    $("formSubmitBtn").addEventListener("click", () => void this.handleFormSubmit());
    $("formReplaceBtn").addEventListener("click", () => void this.handleReplaceSession());
    $("confirmActionBtn").addEventListener("click", () => {
      if (this.ui.confirmAction) void this.ui.confirmAction();
    });
    $("saveSettingsBtn").addEventListener("click", () => void this.handleSaveSettings());

    document
      .querySelectorAll<HTMLInputElement>('input[name="scopeMode"]')
      .forEach((radio) => {
        radio.addEventListener("change", async () => {
          if (!radio.checked || !this.ui.inspection?.supported) return;
          await uiApi.setSiteScope(
            this.ui.inspection.rootDomain,
            radio.value as ScopeMode
          );
          await this.refresh();
          this.openScopeModal();
        });
      });

    $("addSiteGroupBtn").addEventListener("click", () => this.openGroupEditor());
    $("cancelGroupEditBtn").addEventListener("click", () =>
      $("groupEditorBox").classList.add("hidden")
    );
    $("saveGroupEditBtn").addEventListener("click", () => void this.handleSaveGroupEditor());

    $("tabExportBtn").addEventListener("click", () => {
      $("tabExportBtn").classList.add("active");
      $("tabImportBtn").classList.remove("active");
      $("tabExportPane").classList.add("active");
      $("tabImportPane").classList.remove("active");
    });
    $("tabImportBtn").addEventListener("click", () => {
      $("tabImportBtn").classList.add("active");
      $("tabExportBtn").classList.remove("active");
      $("tabImportPane").classList.add("active");
      $("tabExportPane").classList.remove("active");
    });
    $("confirmExportBtn").addEventListener("click", () => void this.handleExport());
    $<HTMLInputElement>("importFileInput").addEventListener("change", (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) {
        this.ui.pendingImportText = null;
        $<HTMLButtonElement>("confirmImportBtn").disabled = true;
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        this.ui.pendingImportText = String(reader.result || "");
        $<HTMLButtonElement>("confirmImportBtn").disabled = false;
      };
      reader.readAsText(file);
    });
    $("confirmImportBtn").addEventListener("click", () => void this.handleImport());

    document.querySelectorAll<HTMLElement>("[data-close-modal]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-close-modal");
        if (id) this.closeModal(id);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.closeAllModals();
        $("menuDropdown").classList.remove("show");
        return;
      }
      const activeModal = document.querySelector(".sheet-modal.show");
      if (activeModal) {
        if (e.key === "Enter" && activeModal.id === "sessionFormModal") {
          e.preventDefault();
          void this.handleFormSubmit();
        }
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) {
        e.preventDefault();
        if (this.ui.activeTab === "all") $<HTMLInputElement>("allSitesSearchInput").focus();
        else if (this.ui.activeTab === "tools") $<HTMLInputElement>("cookieFilterInput").focus();
        else $<HTMLInputElement>("searchInput").focus();
        return;
      }

      if (this.ui.activeTab === "site" && e.key >= "1" && e.key <= "9") {
        const orderNum = parseInt(e.key, 10);
        const match = this.ui.inspection?.sessions.find((s) => s.order === orderNum);
        if (match) void this.handleSwitch(match.id);
      }
    });
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const app = new TahoeSessionApp();
  await app.init();

  const hasExplicitTab = new URLSearchParams(window.location.search).has("tabId");
  const isSidePanel = document.body.getAttribute("data-surface") === "sidepanel";

  if (!hasExplicitTab) {
    const onTabActivated = () => app.scheduleRefresh();
    const onTabUpdated = (
      _tabId: number,
      changeInfo: chrome.tabs.TabChangeInfo,
      tab: chrome.tabs.Tab
    ) => {
      if (tab.active && (changeInfo.url || changeInfo.status === "complete")) {
        app.scheduleRefresh();
      }
    };
    const onWinFocus = () => app.scheduleRefresh();
    const onRuntimeMessage = (msg: { type?: string }) => {
      if (msg && msg.type === MESSAGE_ACTIONS.WORKSPACE_UPDATED) {
        app.scheduleRefresh();
      }
    };

    chrome.tabs.onActivated.addListener(onTabActivated);
    chrome.tabs.onUpdated.addListener(onTabUpdated);
    if (isSidePanel) {
      chrome.windows.onFocusChanged.addListener(onWinFocus);
      chrome.runtime.onMessage.addListener(onRuntimeMessage);
    }

    window.addEventListener("unload", () => {
      chrome.tabs.onActivated.removeListener(onTabActivated);
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
      if (isSidePanel) {
        chrome.windows.onFocusChanged.removeListener(onWinFocus);
        chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      }
    });
  }
});
