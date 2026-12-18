const metaApi = document.querySelector('meta[name="api-base"]')?.content?.trim();
const API_BASE = metaApi || "";

const state = {
  user: null,
  authMode: "login",
  lists: [],
  selectedListId: null,
  items: [],
  filter: "all",
  search: "",
  editingListId: null,
  editingItemId: null,
  deleteTargetList: null,
  draggedItemId: null,
  deferredPrompt: null,
};

const el = {
  userLabel: document.getElementById("userLabel"),
  themeBtn: document.getElementById("themeBtn"),
  installBtn: document.getElementById("installBtn"),
  logoutBtn: document.getElementById("logoutBtn"),
  authSection: document.getElementById("authSection"),
  appSection: document.getElementById("appSection"),
  authHeading: document.getElementById("authHeading"),
  loginTabBtn: document.getElementById("loginTabBtn"),
  signupTabBtn: document.getElementById("signupTabBtn"),
  authError: document.getElementById("authError"),
  authForm: document.getElementById("authForm"),
  authUsername: document.getElementById("authUsername"),
  authPassword: document.getElementById("authPassword"),
  authSubmitBtn: document.getElementById("authSubmitBtn"),
  listsCount: document.getElementById("listsCount"),
  createListForm: document.getElementById("createListForm"),
  newListInput: document.getElementById("newListInput"),
  listsContainer: document.getElementById("listsContainer"),
  activeListTitle: document.getElementById("activeListTitle"),
  activeListStats: document.getElementById("activeListStats"),
  clearCompletedBtn: document.getElementById("clearCompletedBtn"),
  addItemForm: document.getElementById("addItemForm"),
  newItemInput: document.getElementById("newItemInput"),
  newDueDate: document.getElementById("newDueDate"),
  newDueTime: document.getElementById("newDueTime"),
  filterBtns: document.querySelectorAll("[data-filter]"),
  searchInput: document.getElementById("searchInput"),
  itemsList: document.getElementById("itemsList"),
  editModal: document.getElementById("editModal"),
  editItemForm: document.getElementById("editItemForm"),
  editItemText: document.getElementById("editItemText"),
  editItemDate: document.getElementById("editItemDate"),
  editItemTime: document.getElementById("editItemTime"),
  cancelEditBtn: document.getElementById("cancelEditBtn"),
  confirmModal: document.getElementById("confirmModal"),
  confirmDesc: document.getElementById("confirmDesc"),
  cancelDeleteBtn: document.getElementById("cancelDeleteBtn"),
  confirmDeleteBtn: document.getElementById("confirmDeleteBtn"),
  toastBox: document.getElementById("toastBox"),
};

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(msg) {
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = msg;
  el.toastBox.appendChild(node);
  setTimeout(() => node.remove(), 3000);
}

async function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (method !== "GET" && method !== "HEAD") headers["X-Requested-With"] = "fetch";

  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...options,
    headers,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.detail || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function isOverdue(item) {
  if (item.completed || !item.due_date) return false;
  const dt = new Date(`${item.due_date}T${item.due_time || "23:59"}:00`);
  return !Number.isNaN(dt.getTime()) && dt.getTime() < Date.now();
}

function formatDue(item) {
  const dt = new Date(`${item.due_date}T${item.due_time || "12:00"}:00`);
  if (Number.isNaN(dt.getTime())) return item.due_date;
  const datePart = dt.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  if (!item.due_time) return datePart;
  return `${datePart} · ${dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

function renderAuthVisibility() {
  const loggedIn = Boolean(state.user);
  el.authSection.classList.toggle("hidden", loggedIn);
  el.appSection.classList.toggle("hidden", !loggedIn);
  el.logoutBtn.classList.toggle("hidden", !loggedIn);
  el.userLabel.classList.toggle("hidden", !loggedIn);
  el.userLabel.textContent = loggedIn ? state.user.username : "";
}

function renderLists() {
  el.listsCount.textContent = `${state.lists.length} ${state.lists.length === 1 ? "list" : "lists"}`;
  if (state.lists.length === 0) {
    el.listsContainer.innerHTML = `<p style="font-size:0.85rem;color:var(--muted);padding:12px 0;">Create your first list above.</p>`;
    return;
  }

  el.listsContainer.innerHTML = state.lists
    .map((list) => {
      const active = list.id === state.selectedListId;
      if (state.editingListId === list.id) {
        return `
          <form class="list-row" data-rename-form="${list.id}">
            <input class="input" style="min-height:38px;" type="text" value="${escapeHtml(list.name)}" data-rename-input="${list.id}" required />
            <button class="btn btn-primary" style="min-height:38px;padding:0 10px;" type="submit">Save</button>
            <button class="btn" style="min-height:38px;padding:0 10px;" type="button" data-cancel-rename="1">Cancel</button>
          </form>
        `;
      }
      return `
        <div class="list-row ${active ? "active" : ""}">
          <button class="list-select" type="button" data-select-list="${list.id}">
            <div class="list-name">${escapeHtml(list.name)}</div>
            <div class="list-count mono">${list.open_count} open${list.total_count ? ` · ${list.total_count} total` : ""}</div>
          </button>
          <button class="icon-btn" type="button" title="Rename list" aria-label="Rename ${escapeHtml(list.name)}" data-start-rename="${list.id}">✎</button>
          <button class="icon-btn danger" type="button" title="Delete list" aria-label="Delete ${escapeHtml(list.name)}" data-ask-delete-list="${list.id}">✕</button>
        </div>
      `;
    })
    .join("");
}

function renderItems() {
  const activeList = state.lists.find((l) => l.id === state.selectedListId);
  if (!activeList) {
    el.activeListTitle.textContent = "No list selected";
    el.activeListStats.textContent = "Create or pick a list to add items";
    el.clearCompletedBtn.classList.add("hidden");
    el.itemsList.innerHTML = `<li style="padding:36px 20px;text-align:center;color:var(--muted);">No list selected.</li>`;
    return;
  }

  const doneCount = state.items.filter((i) => i.completed).length;
  const openCount = state.items.length - doneCount;
  el.activeListTitle.textContent = activeList.name;
  el.activeListStats.textContent = `${openCount} open · ${doneCount} done · ${state.items.length} total`;
  el.clearCompletedBtn.classList.toggle("hidden", doneCount === 0);

  const q = state.search.trim().toLowerCase();
  const visible = [...state.items]
    .filter((item) => {
      if (state.filter === "open" && item.completed) return false;
      if (state.filter === "done" && !item.completed) return false;
      if (q && !item.title.toLowerCase().includes(q)) return false;
      return true;
    })
    .sort(compareItems);

  if (visible.length === 0) {
    el.itemsList.innerHTML = `<li style="padding:36px 20px;text-align:center;color:var(--muted);">No items to display.</li>`;
    return;
  }

  const canReorder = state.filter === "all" && q === "";
  el.itemsList.innerHTML = visible
    .map((item, idx) => {
      const overdue = isOverdue(item);
      return `
        <li class="item-row ${item.completed ? "done" : ""} ${overdue ? "overdue" : ""}" draggable="${canReorder}" data-item-id="${item.id}">
          <button class="check-btn" type="button" aria-label="Toggle ${escapeHtml(item.title)}" data-toggle-item="${item.id}">${item.completed ? "✓" : ""}</button>
          <div class="item-body">
            <div class="item-title">${escapeHtml(item.title)}</div>
            ${item.due_date ? `<div class="due-text mono">Due ${escapeHtml(formatDue(item))}${overdue ? " · Overdue" : ""}</div>` : ""}
          </div>
          ${canReorder ? `
            <button class="icon-btn" type="button" aria-label="Move up" ${idx === 0 ? "disabled" : ""} data-move-up="${item.id}">↑</button>
            <button class="icon-btn" type="button" aria-label="Move down" ${idx === visible.length - 1 ? "disabled" : ""} data-move-down="${item.id}">↓</button>
          ` : ""}
          <button class="icon-btn" type="button" aria-label="Edit ${escapeHtml(item.title)}" data-edit-item="${item.id}">✎</button>
          <button class="icon-btn danger" type="button" aria-label="Delete ${escapeHtml(item.title)}" data-delete-item="${item.id}">✕</button>
        </li>
      `;
    })
    .join("");
}

async function loadLists(preferredId) {
  state.lists = await api("/api/lists");
  const target = preferredId !== undefined ? preferredId : state.selectedListId;
  if (target && state.lists.some((l) => l.id === target)) {
    state.selectedListId = target;
  } else {
    state.selectedListId = state.lists[0]?.id ?? null;
  }
  renderLists();
  await loadItems();
}

async function loadItems() {
  if (!state.selectedListId) {
    state.items = [];
    renderItems();
    return;
  }
  state.items = await api(`/api/lists/${state.selectedListId}/items`);
  renderItems();
}

function handleError(err) {
  if (err && err.status === 401) {
    state.user = null;
    state.lists = [];
    state.selectedListId = null;
    state.items = [];
    renderAuthVisibility();
  }
  showToast(err?.message || "Something went wrong");
}

function compareItems(a, b) {
  if (a.completed !== b.completed) return a.completed ? 1 : -1;
  return a.position - b.position || a.id - b.id;
}

async function reorderByOffset(itemId, dir) {
  const ordered = [...state.items].sort(compareItems);
  const idx = ordered.findIndex((i) => i.id === itemId);
  const next = idx + dir;
  if (idx === -1 || next < 0 || next >= ordered.length) return;
  const [moved] = ordered.splice(idx, 1);
  ordered.splice(next, 0, moved);
  const ids = ordered.map((i) => i.id);
  try {
    await api(`/api/lists/${state.selectedListId}/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ orderedIds: ids }),
    });
    await loadItems();
  } catch (err) {
    handleError(err);
  }
}

/* Auth Events */
function setAuthMode(mode) {
  state.authMode = mode;
  el.loginTabBtn.classList.toggle("active", mode === "login");
  el.signupTabBtn.classList.toggle("active", mode === "signup");
  el.authHeading.textContent = mode === "login" ? "Sign in to Task Flow" : "Create your account";
  el.authSubmitBtn.textContent = mode === "login" ? "Log in" : "Create account";
  el.authPassword.setAttribute("autocomplete", mode === "login" ? "current-password" : "new-password");
  el.authError.classList.add("hidden");
}

el.loginTabBtn.addEventListener("click", () => setAuthMode("login"));
el.signupTabBtn.addEventListener("click", () => setAuthMode("signup"));

el.authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  el.authError.classList.add("hidden");
  const username = el.authUsername.value.trim();
  const password = el.authPassword.value;
  if (!username || !password) {
    el.authError.textContent = "Email/username and password are required.";
    el.authError.classList.remove("hidden");
    return;
  }
  try {
    const endpoint = state.authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
    const data = await api(endpoint, {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    state.user = data.user;
    el.authPassword.value = "";
    renderAuthVisibility();
    await loadLists();
  } catch (err) {
    el.authError.textContent = err.message;
    el.authError.classList.remove("hidden");
  }
});

el.logoutBtn.addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  state.user = null;
  state.lists = [];
  state.selectedListId = null;
  state.items = [];
  renderAuthVisibility();
});

/* Lists & Items Events */
el.createListForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = el.newListInput.value.trim();
  if (!name) return;
  try {
    const created = await api("/api/lists", { method: "POST", body: JSON.stringify({ name }) });
    el.newListInput.value = "";
    await loadLists(created.id);
    showToast(`Created "${created.name}"`);
  } catch (err) {
    handleError(err);
  }
});

el.listsContainer.addEventListener("click", async (e) => {
  const sel = e.target.closest("[data-select-list]");
  if (sel) {
    state.selectedListId = Number(sel.dataset.selectList);
    renderLists();
    try {
      await loadItems();
    } catch (err) {
      handleError(err);
    }
    return;
  }
  const ren = e.target.closest("[data-start-rename]");
  if (ren) {
    state.editingListId = Number(ren.dataset.startRename);
    renderLists();
    el.listsContainer.querySelector(`[data-rename-input="${state.editingListId}"]`)?.focus();
    return;
  }
  if (e.target.closest("[data-cancel-rename]")) {
    state.editingListId = null;
    renderLists();
    return;
  }
  const del = e.target.closest("[data-ask-delete-list]");
  if (del) {
    const list = state.lists.find((l) => l.id === Number(del.dataset.askDeleteList));
    if (!list) return;
    state.deleteTargetList = list;
    el.confirmDesc.textContent = `Delete "${list.name}" and all ${list.total_count} item(s) inside it? This cannot be undone.`;
    el.confirmModal.classList.remove("hidden");
    el.cancelDeleteBtn.focus();
  }
});

el.listsContainer.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-rename-form]");
  if (!form) return;
  e.preventDefault();
  const id = Number(form.dataset.renameForm);
  const input = form.querySelector(`[data-rename-input="${id}"]`);
  const name = input?.value.trim();
  if (!name) return;
  try {
    await api(`/api/lists/${id}`, { method: "PATCH", body: JSON.stringify({ name }) });
    state.editingListId = null;
    await loadLists(state.selectedListId);
  } catch (err) {
    handleError(err);
  }
});

function closeConfirmModal() {
  state.deleteTargetList = null;
  el.confirmModal.classList.add("hidden");
}

function closeEditModal() {
  state.editingItemId = null;
  el.editModal.classList.add("hidden");
}

el.cancelDeleteBtn.addEventListener("click", closeConfirmModal);
el.confirmModal.addEventListener("click", (e) => {
  if (e.target === el.confirmModal) closeConfirmModal();
});

el.confirmDeleteBtn.addEventListener("click", async () => {
  if (!state.deleteTargetList) return;
  const id = state.deleteTargetList.id;
  try {
    await api(`/api/lists/${id}`, { method: "DELETE" });
    closeConfirmModal();
    await loadLists(state.selectedListId === id ? null : state.selectedListId);
    showToast("List deleted");
  } catch (err) {
    handleError(err);
  }
});

el.newDueDate.addEventListener("change", () => {
  el.newDueTime.disabled = !el.newDueDate.value;
  if (!el.newDueDate.value) el.newDueTime.value = "";
});

el.addItemForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedListId) return;
  const title = el.newItemInput.value.trim();
  if (!title) return;
  const due_date = el.newDueDate.value || null;
  const due_time = due_date && el.newDueTime.value ? el.newDueTime.value : null;
  try {
    await api(`/api/lists/${state.selectedListId}/items`, {
      method: "POST",
      body: JSON.stringify({ title, due_date, due_time }),
    });
    el.newItemInput.value = "";
    el.newDueDate.value = "";
    el.newDueTime.value = "";
    el.newDueTime.disabled = true;
    await loadLists(state.selectedListId);
  } catch (err) {
    handleError(err);
  }
});

el.itemsList.addEventListener("click", async (e) => {
  const toggleBtn = e.target.closest("[data-toggle-item]");
  if (toggleBtn) {
    const item = state.items.find((i) => i.id === Number(toggleBtn.dataset.toggleItem));
    if (!item) return;
    try {
      await api(`/api/items/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ completed: !item.completed }),
      });
      await loadLists(state.selectedListId);
    } catch (err) {
      handleError(err);
    }
    return;
  }
  const delBtn = e.target.closest("[data-delete-item]");
  if (delBtn) {
    try {
      await api(`/api/items/${Number(delBtn.dataset.deleteItem)}`, { method: "DELETE" });
      await loadLists(state.selectedListId);
    } catch (err) {
      handleError(err);
    }
    return;
  }
  const upBtn = e.target.closest("[data-move-up]");
  if (upBtn) return reorderByOffset(Number(upBtn.dataset.moveUp), -1);
  const downBtn = e.target.closest("[data-move-down]");
  if (downBtn) return reorderByOffset(Number(downBtn.dataset.moveDown), 1);

  const editBtn = e.target.closest("[data-edit-item]");
  if (editBtn) {
    const item = state.items.find((i) => i.id === Number(editBtn.dataset.editItem));
    if (!item) return;
    state.editingItemId = item.id;
    el.editItemText.value = item.title;
    el.editItemDate.value = item.due_date || "";
    el.editItemTime.value = item.due_time || "";
    el.editItemTime.disabled = !item.due_date;
    el.editModal.classList.remove("hidden");
    el.editItemText.focus();
  }
});

el.itemsList.addEventListener("dragstart", (e) => {
  const row = e.target.closest("[data-item-id]");
  if (row) state.draggedItemId = Number(row.dataset.itemId);
});
el.itemsList.addEventListener("dragover", (e) => e.preventDefault());
el.itemsList.addEventListener("drop", async (e) => {
  const row = e.target.closest("[data-item-id]");
  if (!row || !state.draggedItemId) return;
  const targetId = Number(row.dataset.itemId);
  const fromId = state.draggedItemId;
  state.draggedItemId = null;
  if (fromId === targetId) return;
  const ordered = [...state.items].sort(compareItems);
  const fromIdx = ordered.findIndex((i) => i.id === fromId);
  const toIdx = ordered.findIndex((i) => i.id === targetId);
  if (fromIdx === -1 || toIdx === -1) return;
  const [moved] = ordered.splice(fromIdx, 1);
  ordered.splice(toIdx, 0, moved);
  try {
    await api(`/api/lists/${state.selectedListId}/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ orderedIds: ordered.map((i) => i.id) }),
    });
    await loadItems();
  } catch (err) {
    handleError(err);
  }
});

el.editItemDate.addEventListener("change", () => {
  el.editItemTime.disabled = !el.editItemDate.value;
  if (!el.editItemDate.value) el.editItemTime.value = "";
});

el.cancelEditBtn.addEventListener("click", closeEditModal);
el.editModal.addEventListener("click", (e) => {
  if (e.target === el.editModal) closeEditModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.editingListId !== null) {
    state.editingListId = null;
    renderLists();
  }
  if (!el.editModal.classList.contains("hidden")) closeEditModal();
  if (!el.confirmModal.classList.contains("hidden")) closeConfirmModal();
});

el.editItemForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.editingItemId) return;
  const title = el.editItemText.value.trim();
  if (!title) return;
  const due_date = el.editItemDate.value || "";
  const due_time = due_date && el.editItemTime.value ? el.editItemTime.value : "";
  try {
    await api(`/api/items/${state.editingItemId}`, {
      method: "PATCH",
      body: JSON.stringify({ title, due_date, due_time }),
    });
    closeEditModal();
    await loadItems();
  } catch (err) {
    handleError(err);
  }
});

el.clearCompletedBtn.addEventListener("click", async () => {
  if (!state.selectedListId) return;
  try {
    await api(`/api/lists/${state.selectedListId}/clear-completed`, { method: "POST" });
    await loadLists(state.selectedListId);
    showToast("Completed items cleared");
  } catch (err) {
    handleError(err);
  }
});

el.filterBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    el.filterBtns.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.filter = btn.dataset.filter;
    renderItems();
  });
});

el.searchInput.addEventListener("input", (e) => {
  state.search = e.target.value;
  renderItems();
});

/* Theme & PWA */
function syncThemeButton() {
  const isDark = document.documentElement.classList.contains("dark");
  el.themeBtn.textContent = isDark ? "Light mode" : "Dark mode";
}
el.themeBtn.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("taskflow_theme", isDark ? "dark" : "light");
  syncThemeButton();
});
if (localStorage.getItem("taskflow_theme") === "light") {
  document.documentElement.classList.remove("dark");
}
syncThemeButton();

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  state.deferredPrompt = e;
  el.installBtn.classList.remove("hidden");
});
el.installBtn.addEventListener("click", async () => {
  if (!state.deferredPrompt) return;
  state.deferredPrompt.prompt();
  await state.deferredPrompt.userChoice;
  state.deferredPrompt = null;
  el.installBtn.classList.add("hidden");
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

/* Boot */
(async () => {
  try {
    const data = await api("/api/auth/me");
    state.user = data.user;
    renderAuthVisibility();
    if (state.user) await loadLists();
  } catch {
    renderAuthVisibility();
  }
})();

