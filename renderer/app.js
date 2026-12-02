'use strict';

(() => {
  const params = new URLSearchParams(location.search);
  const api = (params.get('mock') === '1' && window.__mock) || window.gamersp || window.__mock;
  const viewEl = document.getElementById('view');
  const sidebarEl = document.getElementById('sidebar-body');
  const modalRoot = document.getElementById('modal-root');
  const toastRoot = document.getElementById('toast-root');

  if (!api) {
    viewEl.innerHTML =
      '<div class="page"><div class="empty"><p>当前环境缺少客户端桥接，无法读取本机游戏。</p></div></div>';
    return;
  }

  const FILTERS = {
    all: { name: '全部游戏', icon: 'grid' },
    steam: { name: 'Steam', icon: 'steam' },
    epic: { name: 'Epic Games', icon: 'epic' },
    mihoyo: { name: '米哈游', icon: 'mihoyo' },
    custom: { name: '自定义路径', icon: 'custom' },
  };
  const LAUNCHER_LABEL = {
    steam: 'Steam',
    epic: 'Epic Games',
    mihoyo: '米哈游',
    custom: '自定义',
  };

  const state = {
    info: null,
    settings: null,
    games: [],
    errors: [],
    scanState: 'loading',
    view: 'device',
    filter: 'all',
    shot: params.get('shot') === '1',
    peer: {
      ip: '192.168.31.103',
      online: false,
      checking: true,
      deviceName: '',
      error: '',
    },
    transfers: { active: [], history: [] },
    discovered: [],
    launcherIcons: {},
    peerTimer: null,
  };

  /* ---------------- 基础工具 ---------------- */

  const ICONS = {
    grid:
      '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
    laptop:
      '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>',
    monitor:
      '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
    upload: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    download: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    folder:
      '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2h8A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/>',
    gear:
      '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M4.3 4.3l2.1 2.1M17.6 17.6l2.1 2.1M2.5 12h3M18.5 12h3M4.3 19.7l2.1-2.1M17.6 6.4l2.1-2.1"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v6h-6"/>',
    more:
      '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    link:
      '<path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1 1"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20.1l1-1"/>',
    wifi:
      '<path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1.2" fill="currentColor" stroke="none"/>',
    alert:
      '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L2.4 17.1A2 2 0 0 0 4.1 20h15.8a2 2 0 0 0 1.7-2.9L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    trash:
      '<path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
    gamepad:
      '<rect x="2.5" y="7" width="19" height="10" rx="4"/><path d="M7 10v4M5 12h4"/><circle cx="16" cy="11" r="1" fill="currentColor" stroke="none"/><circle cx="18.5" cy="13.5" r="1" fill="currentColor" stroke="none"/>',
  };

  function icon(name, size = 18, strokeWidth = 1.7) {
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${
      ICONS[name] || ''
    }</svg>`;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let index = 0;
    let current = value;
    while (current >= 1024 && index < units.length - 1) {
      current /= 1024;
      index += 1;
    }
    const digits = current >= 100 ? 0 : current >= 10 ? 1 : 2;
    return `${current.toFixed(digits)} ${units[index]}`;
  }

  function formatSpeed(speed) {
    if (!speed || speed <= 0) return '—';
    const mb = speed / (1024 * 1024);
    if (mb >= 10) return `${Math.round(mb)} MB/s`;
    if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
    const kb = speed / 1024;
    if (kb >= 1) return `${Math.round(kb)} KB/s`;
    return `${Math.round(speed)} B/s`;
  }

  function formatEta(item) {
    if (item.status !== 'active' || !item.speed) return '—';
    const remain = Math.max(0, (item.totalBytes || 0) - (item.bytesDone || 0));
    if (remain <= 0) return '即将完成';
    const seconds = Math.ceil(remain / item.speed);
    if (seconds < 60) return `${seconds} 秒`;
    if (seconds < 3600) return `${Math.ceil(seconds / 60)} 分钟`;
    return `${(seconds / 3600).toFixed(1)} 小时`;
  }

  function formatTime(ts) {
    if (!ts) return '';
    const date = new Date(ts);
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    const options = sameDay
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };
    return date.toLocaleString('zh-CN', options);
  }

  function percentOf(item) {
    if (!item.totalBytes) return item.status === 'done' ? 100 : 0;
    return Math.max(0, Math.min(100, Math.round((item.bytesDone / item.totalBytes) * 100)));
  }

  function effectivePort() {
    return Number(state.settings?.activePort || state.info?.port || 24800);
  }

  function peerPort() {
    return Number(state.settings?.peerPort || 24800);
  }

  function localIp() {
    const list = state.info?.localIps || [];
    return list[0] || '—';
  }

  function peerTitle() {
    if (state.peer.online && state.peer.deviceName) return state.peer.deviceName;
    if (!state.settings.peerIp) return '未选择设备';
    return state.peer.checking ? '正在连接…' : '目标设备';
  }

  function gameById(id) {
    return state.games.find((game) => game.id === id);
  }

  function filteredGames() {
    if (state.filter === 'all') return state.games;
    return state.games.filter((game) => game.launcher === state.filter);
  }

  function launcherCount(launcher) {
    return state.games.filter((game) => game.launcher === launcher).length;
  }

  function totalSize(games) {
    return games.reduce((sum, game) => sum + (Number(game.sizeBytes) || 0), 0);
  }

  function toast(message, type = 'info') {
    const node = document.createElement('div');
    node.className = `toast${type === 'error' ? ' error' : ''}`;
    node.textContent = message;
    toastRoot.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transition = 'opacity .2s ease';
      setTimeout(() => node.remove(), 220);
    }, 2800);
  }

  function badgeHtml(game) {
    if (game.icon) {
      return `<div class="game-badge has-icon"><img src="${game.icon}" alt="" /></div>`;
    }
    const launcherIcon = state.launcherIcons[game.launcher];
    if (launcherIcon) {
      return `<div class="game-badge has-icon"><img src="${launcherIcon}" alt="" /></div>`;
    }
    if (game.launcher === 'custom') {
      return `<div class="game-badge custom">${icon('folder', 20)}</div>`;
    }
    const label = game.launcher === 'steam' ? 'S' : game.launcher === 'epic' ? 'E' : '米';
    return `<div class="game-badge ${game.launcher}">${label}</div>`;
  }

  /* ---------------- 侧边栏 ---------------- */

  function sideItem({ view, filter, iconName, badge, image, label, count, active, dot }) {
    const attrs = [`data-view="${view}"`];
    if (filter) attrs.push(`data-filter="${filter}"`);
    let leading = '';
    if (dot) leading = `<span class="dot${dot === 'online' ? ' online' : ''}"></span>`;
    else if (image) leading = `<span class="side-icon side-icon-img"><img src="${image}" alt="" /></span>`;
    else if (badge)
      leading = `<span class="side-icon badge-${badge}">${
        badge === 'steam' ? 'S' : badge === 'epic' ? 'E' : '米'
      }</span>`;
    else leading = `<span class="side-icon">${icon(iconName || 'grid', 17)}</span>`;
    return `<button class="side-item${active ? ' active' : ''}" ${attrs.join(' ')}>
      ${leading}
      <span class="side-label">${esc(label)}</span>
      ${count ? `<span class="side-count">${count}</span>` : ''}
    </button>`;
  }

  function renderSidebar() {
    const activeCount = state.transfers.active.length;
    const peer = state.peer;
    const discoveredHtml = state.discovered.length
      ? state.discovered
          .map((item) => {
            const selected =
              item.ip === state.settings.peerIp && Number(item.port) === peerPort();
            return `<button class="side-item" data-peer-id="${esc(item.id)}" title="${esc(
              `${item.ip}:${item.port}`
            )}">
              <span class="dot online"></span>
              <span class="side-label">${esc(item.name || item.ip)}</span>
              ${selected ? `<span class="side-check">${icon('check', 14, 2.2)}</span>` : ''}
            </button>`;
          })
          .join('')
      : '<div class="side-empty">正在搜索同一局域网的设备…</div>';
    sidebarEl.innerHTML = `
      <div class="side-group">
        <div class="side-title">我的设备</div>
        ${sideItem({
          view: 'local',
          iconName: 'laptop',
          label: '本机',
          active: state.view === 'local',
          dot: 'online',
        })}
        ${sideItem({
          view: 'device',
          iconName: 'monitor',
          label: '目标设备',
          active: state.view === 'device',
          dot: peer.online ? 'online' : 'offline',
        })}
      </div>
      <div class="side-group">
        <div class="side-title">局域网设备</div>
        ${discoveredHtml}
      </div>
      <div class="side-group">
        <div class="side-title">游戏库</div>
        ${sideItem({
          view: 'library',
          filter: 'all',
          iconName: 'grid',
          label: '全部游戏',
          count: state.games.length,
          active: state.view === 'library' && state.filter === 'all',
        })}
        ${sideItem({
          view: 'library',
          filter: 'steam',
          badge: 'steam',
          image: state.launcherIcons.steam,
          label: 'Steam',
          count: launcherCount('steam'),
          active: state.view === 'library' && state.filter === 'steam',
        })}
        ${sideItem({
          view: 'library',
          filter: 'epic',
          badge: 'epic',
          image: state.launcherIcons.epic,
          label: 'Epic Games',
          count: launcherCount('epic'),
          active: state.view === 'library' && state.filter === 'epic',
        })}
        ${sideItem({
          view: 'library',
          filter: 'mihoyo',
          badge: 'mihoyo',
          image: state.launcherIcons.mihoyo,
          label: '米哈游',
          count: launcherCount('mihoyo'),
          active: state.view === 'library' && state.filter === 'mihoyo',
        })}
        ${sideItem({
          view: 'library',
          filter: 'custom',
          iconName: 'folder',
          label: '自定义路径',
          count: launcherCount('custom'),
          active: state.view === 'library' && state.filter === 'custom',
        })}
      </div>
      <div class="side-group">
        ${sideItem({
          view: 'transfers',
          iconName: 'clock',
          label: '传输记录',
          count: activeCount || '',
          active: state.view === 'transfers',
        })}
      </div>
    `;
    const settingsButton = document.querySelector('.side-settings');
    if (settingsButton) settingsButton.classList.toggle('active', state.view === 'settings');
  }

  /* ---------------- 页面片段 ---------------- */

  function gameCard(game) {
    const meta = [LAUNCHER_LABEL[game.launcher] || game.launcherName, formatBytes(game.sizeBytes)];
    if (game.meta && game.meta.version) meta.push(`v${game.meta.version}`);
    if (!game.exists) meta.push('目录不存在');
    const removeBtn =
      game.launcher === 'custom'
        ? `<button class="text-btn muted" data-action="remove-custom" data-id="${esc(game.id)}">移除</button>`
        : '';
    return `<div class="game-card">
      ${badgeHtml(game)}
      <div class="game-info">
        <div class="game-name" title="${esc(game.name)}">${esc(game.name)}</div>
        <div class="game-meta">
          <span>${esc(meta[0])}</span>
          <span class="sep"></span>
          <span>${esc(meta[1])}</span>
          ${meta[2] ? `<span class="sep"></span><span>${esc(meta[2])}</span>` : ''}
        </div>
        <div class="game-path" data-action="open-path" data-path="${esc(game.path)}" title="${esc(
      game.path
    )}">${esc(game.path)}</div>
      </div>
      <div class="game-actions">
        <button class="btn primary sm" data-action="send" data-id="${esc(game.id)}" ${
      game.exists ? '' : 'disabled'
    }>${icon('upload', 13, 2)}发送</button>
        ${removeBtn}
      </div>
    </div>`;
  }

  function addCardHtml() {
    return `<button class="add-card" data-action="add-custom">
      <span class="add-plus">${icon('plus', 15, 2)}</span>
      添加自定义游戏路径
    </button>`;
  }

  function gamesSectionHtml(title, games, options = {}) {
    const showAdd = options.showAdd !== false;
    const count = games.length;
    let body;
    if (state.scanState === 'loading' && state.games.length === 0) {
      body = `<div class="empty" style="grid-column:1/-1"><div class="empty-icon">${icon(
        'refresh',
        22
      )}</div><p>正在扫描本机游戏库…</p></div>`;
    } else if (count === 0) {
      body = `<div class="empty" style="grid-column:1/-1"><div class="empty-icon">${icon(
        'gamepad',
        22
      )}</div><p>还没有发现游戏。<br/>可以在启动器安装后点击刷新，或添加自定义目录。</p></div>`;
    } else {
      body = games.map(gameCard).join('');
    }
    return `<section>
      <div class="section-head">
        <h2>${esc(title)}</h2>
        <span class="section-count">${count ? `${count} 款 · ${formatBytes(totalSize(games))}` : ''}</span>
        <span class="spacer"></span>
        <button class="text-btn" data-action="refresh">${icon('refresh', 13, 2)} 重新扫描</button>
      </div>
      <div class="game-grid">
        ${body}
        ${showAdd && state.scanState !== 'loading' ? addCardHtml() : ''}
      </div>
      ${
        state.errors && state.errors.length
          ? `<div class="scan-error">${state.errors.map(esc).join('<br/>')}</div>`
          : ''
      }
    </section>`;
  }

  function heroHtml(mode) {
    const localTag =
      mode === 'local'
        ? state.settings.receiveEnabled
          ? '接收已开启'
          : '接收已关闭'
        : `端口 ${effectivePort()}`;
    const peerTag = state.peer.online ? '在线' : '未连接';
    return `<div class="hero">
      <div class="hero-node">
        <div class="node-icon">${icon('laptop', 21)}</div>
        <div class="node-name">${esc(state.info.deviceName || '本机')}</div>
        <div class="node-ip">${esc(localIp())}</div>
        <div class="node-tag${mode === 'local' && state.settings.receiveEnabled ? '' : ' idle'}">
          <span class="dot${mode === 'local' && state.settings.receiveEnabled ? ' online' : ''}" style="width:5px;height:5px;box-shadow:none"></span>
          ${esc(localTag)}
        </div>
      </div>
      <div class="hero-link">
        <div class="hero-line"></div>
        <div class="hero-link-text">局域网直连</div>
        <div class="hero-link-sub">${esc(state.settings.peerIp || '等待选择设备')} · ${peerPort()}</div>
      </div>
      <div class="hero-node">
        <div class="node-icon">${icon('monitor', 21)}</div>
        <div class="node-name">${esc(peerTitle())}</div>
        <div class="node-ip">${esc(state.settings.peerIp || '未连接')}</div>
        <div class="node-tag${state.peer.online ? '' : ' idle'}">
          <span class="dot${state.peer.online ? ' online' : ''}" style="width:5px;height:5px;box-shadow:none"></span>
          ${esc(peerTag)}
        </div>
      </div>
    </div>`;
  }

  function bannerHtml(mode) {
    if (mode === 'local') {
      if (state.info.serverError) {
        return `<div class="banner warn">${icon('alert')}<div class="banner-text"><strong>接收服务未启动：</strong>${esc(
          state.info.serverError
        )}</div><button class="banner-btn" data-action="go-settings">去设置</button></div>`;
      }
      if (state.settings.receiveEnabled) {
        return `<div class="banner">${icon('wifi')}<div class="banner-text"><strong>接收模式已开启</strong> · 其他设备可以通过 <strong>${esc(
          localIp()
        )}:${effectivePort()}</strong> 向本机发送游戏</div><button class="banner-btn" data-action="open-receive">打开接收目录</button></div>`;
      }
      return `<div class="banner warn">${icon('alert')}<div class="banner-text"><strong>接收模式已关闭</strong> · 其他设备暂时无法向本机发送游戏</div><button class="banner-btn" data-action="toggle-receive">开启接收</button></div>`;
    }
    if (!state.settings.peerIp) {
      return `<div class="banner warn">${icon('wifi')}<div class="banner-text"><strong>还没有选择目标设备</strong> · 从左侧“局域网设备”里选择一台，或到设置中手动填写 IP</div><button class="banner-btn" data-action="go-settings">去设置</button></div>`;
    }
    if (state.peer.checking) {
      return `<div class="banner">${icon('link')}<div class="banner-text">正在探测目标设备…</div></div>`;
    }
    if (state.peer.online) {
      return `<div class="banner">${icon('link')}<div class="banner-text"><strong>已连接</strong> · 本机可以通过局域网向该设备发送游戏文件，游戏将在对方接收目录中还原</div><button class="banner-btn" data-action="retry-peer">重新探测</button></div>`;
    }
    return `<div class="banner warn">${icon('alert')}<div class="banner-text"><strong>未连接</strong> · 请确认目标电脑已打开 GameRsp、两机在同一局域网，且端口一致${
      state.peer.error ? `（${esc(state.peer.error)}）` : ''
    }</div><button class="banner-btn" data-action="retry-peer">重试</button></div>`;
  }

  function deviceActionsHtml(mode) {
    if (mode === 'local') {
      return `<div class="actionbar">
        <button class="action" data-action="toggle-receive">${icon('wifi')}接收模式
          <span class="switch${state.settings.receiveEnabled ? ' on' : ''}" style="pointer-events:none"></span>
        </button>
        <button class="action" data-action="open-receive">${icon('folder')}打开接收目录</button>
        <button class="action" data-action="go-transfers">${icon('clock')}传输记录</button>
        <button class="action" data-action="refresh">${icon('refresh')}重新扫描</button>
      </div>`;
    }
    return `<div class="actionbar">
      <button class="action" data-action="focus-games">${icon('upload')}发送游戏</button>
      <button class="action" data-action="retry-peer">${icon('refresh')}重新探测</button>
      <button class="action" data-action="open-receive">${icon('folder')}打开接收目录</button>
      <button class="action" data-action="go-transfers">${icon('clock')}传输记录</button>
    </div>`;
  }

  function deviceView(mode) {
    const isLocal = mode === 'local';
    const title = isLocal ? state.info.deviceName || '本机' : peerTitle();
    const sub = isLocal
      ? `${localIp()} · 监听端口 ${effectivePort()}`
      : `${state.settings.peerIp} · 端口 ${peerPort()}`;
    const pill = isLocal
      ? `<span class="pill"><span class="dot"></span>在线</span>`
      : `<span class="pill${state.peer.online ? '' : ' offline'}"><span class="dot"></span>${
          state.peer.checking ? '检测中' : state.peer.online ? '在线' : '离线'
        }</span>`;
    return `<div class="page-head">
        <div>
          <div class="head-main">${pill}<h1>${esc(title)}</h1></div>
          <div class="head-sub">${esc(sub)}</div>
        </div>
      </div>
      ${bannerHtml(mode)}
      ${heroHtml(mode)}
      ${deviceActionsHtml(mode)}
      ${gamesSectionHtml(isLocal ? '本机游戏库' : '可发送的游戏', state.games)}`;
  }

  function libraryView() {
    const filter = FILTERS[state.filter] || FILTERS.all;
    const games = filteredGames();
    return `<div class="page-head">
        <div>
          <div class="head-main"><h1>${esc(filter.name)}</h1></div>
          <div class="head-sub">已识别 ${games.length} 款游戏 · 共 ${formatBytes(
      totalSize(games)
    )} · 发送后可在目标机对应启动器中重新指定目录</div>
        </div>
      </div>
      ${gamesSectionHtml('本机游戏', games)}`;
  }

  function transferCard(item) {
    const percent = percentOf(item);
    const peerText = item.direction === 'send' ? `发送到 ${item.peer || '目标设备'}` : `来自 ${item.peer || '局域网设备'}`;
    const openTarget = item.direction === 'send' ? item.path : item.destPath;
    return `<div class="transfer-card" data-tid="${esc(item.id)}">
      <div class="transfer-top">
        <span class="history-icon ${item.direction}">${icon(
      item.direction === 'send' ? 'upload' : 'download',
      16
    )}</span>
        <span class="transfer-name">${esc(item.name)}</span>
        <span class="transfer-peer">${esc(peerText)}</span>
        <span class="transfer-percent" data-field="percent">${percent}%</span>
      </div>
      <div class="progress"><div class="progress-fill" data-field="fill" style="width:${percent}%"></div></div>
      <div class="transfer-bottom">
        <span data-field="bytes">${formatBytes(item.bytesDone)} / ${formatBytes(item.totalBytes)}</span>
        <span data-field="speed">${formatSpeed(item.speed)}</span>
        <span data-field="eta">剩余 ${formatEta(item)}</span>
        <span class="spacer"></span>
        ${
          openTarget
            ? `<button class="text-btn" data-action="open-path" data-path="${esc(openTarget)}">打开目录</button>`
            : ''
        }
        <button class="text-btn" data-action="cancel" data-id="${esc(item.id)}">取消</button>
      </div>
    </div>`;
  }

  // 进度事件只更新已有卡片的内容，避免整页重建导致的闪烁
  function updateTransferCard(item) {
    const card = viewEl.querySelector(`[data-tid="${item.id}"]`);
    if (!card) return false;
    const percent = percentOf(item);
    const percentEl = card.querySelector('[data-field="percent"]');
    if (percentEl) percentEl.textContent = `${percent}%`;
    const fill = card.querySelector('[data-field="fill"]');
    if (fill) fill.style.width = `${percent}%`;
    const bytes = card.querySelector('[data-field="bytes"]');
    if (bytes) bytes.textContent = `${formatBytes(item.bytesDone)} / ${formatBytes(item.totalBytes)}`;
    const speed = card.querySelector('[data-field="speed"]');
    if (speed) speed.textContent = formatSpeed(item.speed);
    const eta = card.querySelector('[data-field="eta"]');
    if (eta) eta.textContent = `剩余 ${formatEta(item)}`;
    return true;
  }

  // 传输记录页以外也显示一条正在进行的传输，避免接收端停在本机页时看不到进度
  function updateTransferStrip() {
    const strip = document.getElementById('transfer-strip');
    if (!strip) return;
    const active = state.transfers.active;
    if (!active.length || state.view === 'transfers') {
      strip.hidden = true;
      return;
    }
    const item = active[0];
    const receiving = item.direction !== 'send';
    const percent = percentOf(item);
    strip.hidden = false;
    const dir = receiving ? 'receive' : 'send';
    if (strip.dataset.dir !== dir) {
      strip.dataset.dir = dir;
      document.getElementById('strip-icon').innerHTML = icon(receiving ? 'download' : 'upload', 16);
    }
    document.getElementById('strip-title').textContent = `${receiving ? '正在接收' : '正在发送'} ${item.name}${
      active.length > 1 ? ` 等 ${active.length} 个任务` : ''
    }`;
    document.getElementById('strip-pct').textContent = `${percent}%`;
    document.getElementById('strip-fill').style.width = `${percent}%`;
  }

  function historyRow(item) {
    const chipClass =
      item.status === 'done' ? 'done' : item.status === 'failed' ? 'failed' : 'cancelled';
    const chipText = item.status === 'done' ? '已完成' : item.status === 'failed' ? '失败' : '已取消';
    const peerText =
      item.direction === 'send' ? `发送到 ${item.peer || '目标设备'}` : `来自 ${item.peer || '局域网设备'}`;
    // 米哈游启动器不读外部清单，接收后需用户在启动器里定位一次目录
    const mihoyoHint =
      item.direction === 'receive' && item.status === 'done' && item.launcher === 'mihoyo' && item.destPath
        ? `<div class="history-hint">需在米哈游启动器中点“已安装？定位游戏”，选择：<span class="history-hint-path">${esc(
            item.destPath
          )}</span><button class="text-btn" data-action="open-mihoyo-launcher">打开启动器</button></div>`
        : '';
    // 发送记录打开源目录，接收记录打开落盘目录；失败/取消的发送任务可以继续传输
    const openTarget = item.direction === 'send' ? item.path : item.destPath;
    const canResume =
      item.direction === 'send' &&
      Boolean(item.path) &&
      (item.status === 'failed' || item.status === 'cancelled');
    const actions = [
      openTarget
        ? `<button class="text-btn" data-action="open-path" data-path="${esc(openTarget)}">${
            item.direction === 'send' ? '打开源目录' : '打开文件夹'
          }</button>`
        : '',
      canResume ? `<button class="text-btn" data-action="resume" data-id="${esc(item.id)}">续传</button>` : '',
    ]
      .filter(Boolean)
      .join('');
    return `<div class="history-row">
      <span class="history-icon ${item.direction}">${icon(
      item.direction === 'send' ? 'upload' : 'download',
      16
    )}</span>
      <div class="history-main">
        <div class="history-name">${esc(item.name)}</div>
        <div class="history-meta">${esc(peerText)} · ${formatBytes(
      item.bytesDone || item.totalBytes
    )} · ${formatTime(item.finishedAt)}</div>
        ${actions ? `<div class="history-actions">${actions}</div>` : ''}
        ${mihoyoHint}
      </div>
      <span class="chip ${chipClass}">${chipText}</span>
    </div>`;
  }

  function transfersView() {
    const active = state.transfers.active;
    const history = state.transfers.history;
    return `<div class="page-head">
        <div>
          <div class="head-main"><h1>传输记录</h1></div>
          <div class="head-sub">当前 ${active.length} 个进行中的任务 · 历史 ${history.length} 条</div>
        </div>
        ${
          history.length
            ? `<button class="text-btn" data-action="clear-history" style="margin-left:auto">${icon(
                'trash',
                13,
                2
              )} 清除记录</button>`
            : ''
        }
      </div>
      <section style="margin-bottom:26px">
        <div class="section-head"><h2>进行中</h2></div>
        ${
          active.length
            ? active.map(transferCard).join('')
            : `<div class="empty"><div class="empty-icon">${icon(
                'upload',
                22
              )}</div><p>当前没有进行中的传输。<br/>在设备页选择游戏并点击“发送”即可开始。</p></div>`
        }
      </section>
      <section>
        <div class="section-head"><h2>最近传输</h2></div>
        ${
          history.length
            ? `<div>${history.map(historyRow).join('')}</div>`
            : `<div class="empty"><div class="empty-icon">${icon(
                'clock',
                22
              )}</div><p>还没有传输记录。</p></div>`
        }
      </section>`;
  }

  function settingsHtml() {
    const s = state.settings;
    const ips = (state.info.localIps || []).join(' / ') || '—';
    return `<div class="page-head">
        <div>
          <div class="head-main"><h1>设置</h1></div>
          <div class="head-sub">两台电脑需要处于同一局域网，并保持端口一致</div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-title">设备</div>
        <div class="form-row">
          <label>设备名称</label>
          <input class="input" id="set-name" value="${esc(s.deviceName)}" maxlength="40" />
        </div>
        <div class="form-row">
          <label>本机地址</label>
          <div class="value">${esc(ips)} · 监听端口 ${effectivePort()}</div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-title">连接</div>
        <div class="form-row">
          <label>目标 IP</label>
          <input class="input" id="set-ip" value="${esc(s.peerIp)}" placeholder="从左侧设备列表选择，或手动输入对端 IP" />
        </div>
        <div class="form-row">
          <label>本机端口</label>
          <input class="input" id="set-port" type="number" min="1024" max="65535" value="${esc(
            s.port
          )}" />
        </div>
        <div class="form-row">
          <label>目标端口</label>
          <input class="input" id="set-peer-port" type="number" min="1024" max="65535" value="${esc(
            s.peerPort || 24800
          )}" />
        </div>
        <p class="hint">左侧会自动发现同一局域网的 GameRsp 设备，也可以手动填写。首次启动如弹出 Windows 防火墙提示，请允许“专用网络”访问（TCP 24800 与 UDP 24801）。端口被占用时会自动顺延，可在“本机地址”中查看实际监听端口。</p>
      </div>
      <div class="panel">
        <div class="panel-title">接收</div>
        <div class="form-row">
          <label>允许接收</label>
          <div><button class="switch${s.receiveEnabled ? ' on' : ''}" data-action="toggle-setting-receive"></button></div>
        </div>
        <div class="form-row">
          <label>接收目录</label>
          <div class="path-picker">
            <input class="input" id="set-dir" value="${esc(s.receiveDir)}" readonly />
            <button class="btn" data-action="pick-dir">选择</button>
          </div>
        </div>
        <p class="hint">Steam / Epic / 米哈游 游戏会优先放进本机对应启动器的游戏目录（例如 Steam 库的 steamapps\\common）；未检测到对应启动器或目录不可写时，才使用这里设置的目录。自定义路径始终使用该目录。</p>
      </div>
      <div class="settings-actions">
        <button class="btn primary" data-action="save-settings">保存设置</button>
      </div>`;
  }

  /* ---------------- 渲染 ---------------- */

  function renderView() {
    if (!state.info || !state.settings) return;
    let html = '';
    if (state.view === 'device') html = deviceView('device');
    else if (state.view === 'local') html = deviceView('local');
    else if (state.view === 'library') html = libraryView();
    else if (state.view === 'transfers') html = transfersView();
    else if (state.view === 'settings') html = settingsHtml();
    viewEl.innerHTML = `<div class="page">${html}</div>`;
    updateTransferStrip();
  }

  function renderAll() {
    renderSidebar();
    renderView();
  }

  /* ---------------- 交互 ---------------- */

  async function checkPeer(silent = false) {
    if (!state.settings || !state.info) return;
    if (!state.settings.peerIp) {
      state.peer.online = false;
      state.peer.deviceName = '';
      state.peer.error = '';
      state.peer.checking = false;
      renderSidebar();
      if (state.view === 'device' || state.view === 'local') renderView();
      return;
    }
    const before = {
      online: state.peer.online,
      deviceName: state.peer.deviceName,
      error: state.peer.error,
      checking: state.peer.checking,
    };
    if (!silent) state.peer.checking = true;
    const result = await api.pingPeer(state.settings.peerIp, peerPort());
    state.peer.online = Boolean(result.ok);
    state.peer.deviceName = result.ok ? result.peer.deviceName || '' : '';
    state.peer.error = result.ok ? '' : result.error || '';
    state.peer.checking = false;
    // 后台轮询状态没变化时不重渲染，否则设备页每 6 秒会被重置滚动位置
    const changed =
      before.online !== state.peer.online ||
      before.deviceName !== state.peer.deviceName ||
      before.error !== state.peer.error ||
      before.checking !== state.peer.checking;
    if (silent && !changed) return;
    renderSidebar();
    if (state.view === 'device' || state.view === 'local') renderView();
  }

  async function refreshGames(force = true) {
    if (state.scanState === 'loading' && !force) return;
    try {
      const result = await api.scanGames(force);
      if (result.ok) {
        state.games = result.games;
        state.errors = result.errors || [];
      }
      state.scanState = 'ready';
    } catch (err) {
      state.scanState = 'ready';
      state.errors = [err.message];
    }
    renderAll();
  }

  async function sendGame(id, button) {
    const game = gameById(id);
    if (!game) return;
    if (!state.peer.online) {
      toast('目标设备未连接，请先确认对方已打开 GameRsp', 'error');
      return;
    }
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = '准备中';
    const result = await api.sendGame({
      ip: state.settings.peerIp,
      port: peerPort(),
      game,
    });
    button.disabled = false;
    button.innerHTML = original;
    if (!result.ok) {
      toast(result.error || '发送失败', 'error');
      return;
    }
    toast(`已开始发送：${game.name}`);
    state.view = 'transfers';
    await pullTransfers();
  }

  async function pullTransfers() {
    try {
      const data = await api.listTransfers();
      state.transfers = { active: data.active || [], history: data.history || [] };
    } catch {
      // 忽略刷新失败
    }
    if (state.view === 'transfers') renderView();
    else updateTransferStrip();
    renderSidebar();
  }

  async function toggleReceive() {
    const next = !state.settings.receiveEnabled;
    const result = await api.saveSettings({ receiveEnabled: next });
    if (!result.ok) {
      toast(result.error || '操作失败', 'error');
      return;
    }
    state.settings = { ...state.settings, ...result.settings };
    toast(next ? '接收模式已开启' : '接收模式已关闭');
    renderAll();
  }

  async function openReceiveDir() {
    const target = state.settings.receiveDir;
    if (!target) {
      toast('还没有配置接收目录', 'error');
      return;
    }
    const result = await api.openPath(target);
    if (!result.ok) toast(result.error || '无法打开接收目录', 'error');
  }

  async function saveSettings() {
    const name = document.getElementById('set-name');
    const ip = document.getElementById('set-ip');
    const port = document.getElementById('set-port');
    const peerPortInput = document.getElementById('set-peer-port');
    const dir = document.getElementById('set-dir');
    const receiveSwitch = document.querySelector('[data-action="toggle-setting-receive"]');
    if (!name || !ip || !port || !dir || !receiveSwitch) return;

    const result = await api.saveSettings({
      deviceName: name.value.trim(),
      peerIp: ip.value.trim(),
      port: Number(port.value),
      peerPort: peerPortInput ? Number(peerPortInput.value) : undefined,
      receiveEnabled: receiveSwitch.classList.contains('on'),
      receiveDir: dir.value.trim(),
    });
    if (!result.ok) {
      toast(result.error || '保存失败', 'error');
      return;
    }
    state.settings = { ...state.settings, ...result.settings };
    state.info.port = result.settings.activePort;
    state.info.peerIp = result.settings.peerIp;
    state.info.receiveEnabled = result.settings.receiveEnabled;
    toast('设置已保存');
    renderSidebar();
    checkPeer(true);
  }

  async function addCustomByPicker() {
    const picked = await api.pickFolder({ title: '选择游戏目录' });
    if (!picked.ok) return;
    openCustomModal(picked.path);
  }

  function openCustomModal(folderPath) {
    const fallback = String(folderPath).split(/[\\/]/).filter(Boolean).pop() || '新游戏';
    modalRoot.innerHTML = `<div class="modal-mask">
      <div class="modal">
        <h3>添加自定义游戏</h3>
        <p>选择游戏根目录后，发送时会把整个目录按原结构还原到对方接收目录。</p>
        <input class="input" id="custom-name" maxlength="60" value="${esc(fallback)}" />
        <div class="modal-path">${esc(folderPath)}</div>
        <div class="modal-actions">
          <button class="btn" id="modal-cancel">取消</button>
          <button class="btn primary" id="modal-ok">添加</button>
        </div>
      </div>
    </div>`;
    const input = document.getElementById('custom-name');
    input.focus();
    input.select();
    document.getElementById('modal-cancel').addEventListener('click', closeModal);
    document.getElementById('modal-ok').addEventListener('click', async () => {
      const name = input.value.trim();
      if (!name) {
        toast('请填写游戏名称', 'error');
        return;
      }
      const result = await api.addCustomGame({ name, path: folderPath });
      if (!result.ok) {
        toast(result.error || '添加失败', 'error');
        return;
      }
      closeModal();
      toast('已添加自定义游戏');
      await refreshGames(true);
    });
    document.querySelector('.modal-mask').addEventListener('click', (event) => {
      if (event.target.classList.contains('modal-mask')) closeModal();
    });
  }

  function closeModal() {
    modalRoot.innerHTML = '';
  }

  function confirmRemove(game) {
    modalRoot.innerHTML = `<div class="modal-mask">
      <div class="modal">
        <h3>移除自定义路径</h3>
        <p>只会从 GameRsp 的列表中移除，不会删除磁盘上的游戏文件。</p>
        <div class="modal-path">${esc(game.path)}</div>
        <div class="modal-actions">
          <button class="btn" id="modal-cancel">取消</button>
          <button class="btn primary" id="modal-ok">移除</button>
        </div>
      </div>
    </div>`;
    document.getElementById('modal-cancel').addEventListener('click', closeModal);
    document.getElementById('modal-ok').addEventListener('click', async () => {
      const result = await api.removeCustomGame(game.id);
      closeModal();
      if (!result.ok) {
        toast(result.error || '移除失败', 'error');
        return;
      }
      toast('已移除自定义路径');
      await refreshGames(true);
    });
  }

  function confirmClearHistory() {
    modalRoot.innerHTML = `<div class="modal-mask">
      <div class="modal">
        <h3>清除传输记录</h3>
        <p>只清空这里的传输历史，不会删除已接收或已发送的游戏文件。</p>
        <div class="modal-actions">
          <button class="btn" id="modal-cancel">取消</button>
          <button class="btn primary" id="modal-ok">清除</button>
        </div>
      </div>
    </div>`;
    document.getElementById('modal-cancel').addEventListener('click', closeModal);
    document.getElementById('modal-ok').addEventListener('click', async () => {
      const result = await api.clearHistory();
      closeModal();
      if (result && result.ok === false) {
        toast(result.error || '清除失败', 'error');
        return;
      }
      state.transfers = { active: state.transfers.active, history: [] };
      toast('已清除传输记录');
      renderAll();
    });
    document.querySelector('.modal-mask').addEventListener('click', (event) => {
      if (event.target.classList.contains('modal-mask')) closeModal();
    });
  }

  async function selectPeer(peerId) {
    const peer = state.discovered.find((item) => item.id === peerId);
    if (!peer) return;
    state.settings.peerIp = peer.ip;
    state.settings.peerPort = peer.port;
    const result = await api.saveSettings({ peerIp: peer.ip, peerPort: peer.port });
    if (result.ok) state.settings = { ...state.settings, ...result.settings };
    toast(`已选择设备：${peer.name || peer.ip}`);
    state.view = 'device';
    renderAll();
    checkPeer(true);
  }

  function maybeAutoSelectPeer() {
    if (!state.settings || state.settings.peerIp) return;
    if (state.discovered.length !== 1) return;
    const peer = state.discovered[0];
    state.settings.peerIp = peer.ip;
    state.settings.peerPort = peer.port;
    api
      .saveSettings({ peerIp: peer.ip, peerPort: peer.port })
      .then((result) => {
        if (result && result.ok) state.settings = { ...state.settings, ...result.settings };
      })
      .catch(() => {});
    checkPeer(true);
  }

  function navigate(view, filter) {
    if (view === 'library') {
      state.filter = filter || 'all';
      state.view = 'library';
    } else if (view === 'transfers') {
      state.view = 'transfers';
      pullTransfers();
    } else {
      state.view = view;
    }
    renderAll();
  }

  /* ---------------- 事件绑定 ---------------- */

  viewEl.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action === 'send') {
      await sendGame(target.dataset.id, target);
      return;
    }
    if (action === 'add-custom') {
      await addCustomByPicker();
      return;
    }
    if (action === 'refresh') {
      await refreshGames(true);
      return;
    }
    if (action === 'retry-peer') {
      state.peer.checking = true;
      renderView();
      await checkPeer(false);
      return;
    }
    if (action === 'toggle-receive') {
      await toggleReceive();
      return;
    }
    if (action === 'toggle-setting-receive') {
      target.classList.toggle('on');
      return;
    }
    if (action === 'open-receive') {
      await openReceiveDir();
      return;
    }
    if (action === 'go-transfers') {
      navigate('transfers');
      return;
    }
    if (action === 'go-settings') {
      navigate('settings');
      return;
    }
    if (action === 'focus-games') {
      const section = viewEl.querySelector('.game-grid');
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (action === 'cancel') {
      const result = await api.cancelTransfer(target.dataset.id);
      if (!result.ok) toast(result.error || '取消失败', 'error');
      return;
    }
    if (action === 'resume') {
      target.disabled = true;
      const result = await api.resumeTransfer(target.dataset.id);
      if (!result.ok) {
        target.disabled = false;
        toast(result.error || '续传失败', 'error');
        return;
      }
      toast('已开始续传，已完成的文件会自动跳过');
      state.view = 'transfers';
      await pullTransfers();
      return;
    }
    if (action === 'open-path') {
      const result = await api.openPath(target.dataset.path);
      if (!result.ok) toast(result.error || '无法打开目录', 'error');
      return;
    }
    if (action === 'open-mihoyo-launcher') {
      const result = await api.openLauncher('mihoyo');
      if (!result.ok) toast(result.error || '无法打开米哈游启动器', 'error');
      return;
    }
    if (action === 'remove-custom') {
      const game = gameById(target.dataset.id);
      if (game) confirmRemove(game);
      return;
    }
    if (action === 'clear-history') {
      confirmClearHistory();
      return;
    }
    if (action === 'pick-dir') {
      const picked = await api.pickFolder({
        title: '选择接收目录',
        defaultPath: state.settings.receiveDir,
      });
      if (picked.ok) {
        const input = document.getElementById('set-dir');
        if (input) input.value = picked.path;
      }
      return;
    }
    if (action === 'save-settings') {
      await saveSettings();
    }
  });

  sidebarEl.addEventListener('click', (event) => {
    const peerButton = event.target.closest('[data-peer-id]');
    if (peerButton) {
      selectPeer(peerButton.dataset.peerId);
      return;
    }
    const button = event.target.closest('[data-view]');
    if (!button) return;
    navigate(button.dataset.view, button.dataset.filter);
  });

  document.querySelector('.side-settings').addEventListener('click', () => navigate('settings'));

  document.getElementById('transfer-strip').addEventListener('click', () => navigate('transfers'));

  document.getElementById('settings-icon').innerHTML = icon('gear', 17);
  document.getElementById('win-min').addEventListener('click', () => api.window.minimize());
  document.getElementById('win-max').addEventListener('click', () => api.window.toggleMax());
  document.getElementById('win-close').addEventListener('click', () => api.window.close());

  if (api.onLauncherIcons) {
    api.onLauncherIcons((icons) => {
      state.launcherIcons = icons || {};
      if (!state.info || !state.settings) return;
      renderSidebar();
      if (state.view !== 'settings') renderView();
    });
  }

  if (api.onDiscovery) {
    api.onDiscovery((peers) => {
      state.discovered = Array.isArray(peers) ? peers : [];
      if (!state.settings) return;
      maybeAutoSelectPeer();
      renderSidebar();
      if (state.view === 'device' || state.view === 'local') renderView();
    });
  }

  api.onTransfer((dto) => {
    if (!dto || !dto.id) return;
    const list = state.transfers.active;
    const index = list.findIndex((item) => item.id === dto.id);
    const entry = index >= 0 ? { ...list[index], ...dto } : dto;
    if (index >= 0) list[index] = entry;
    else list.unshift(entry);

    // 进度更新不重建侧栏，只有新任务增加时才刷新计数
    if (index < 0) renderSidebar();
    updateTransferStrip();

    if (state.view === 'transfers') {
      if (index >= 0 && updateTransferCard(entry)) return;
      renderView();
    }
  });

  api.onTransferFinished((dto) => {
    if (!dto || !dto.id) return;
    state.transfers.active = state.transfers.active.filter((item) => item.id !== dto.id);
    state.transfers.history = [
      dto,
      ...state.transfers.history.filter((item) => item.id !== dto.id),
    ].slice(0, 60);
    renderSidebar();
    if (state.view === 'transfers') renderView();
    else updateTransferStrip();
    if (dto.status === 'done') toast(`${dto.name} 传输完成`);
    else if (dto.status === 'failed') toast(`${dto.name} 传输失败：${dto.error || '未知错误'}`, 'error');
  });

  /* ---------------- 启动 ---------------- */

  async function init() {
    try {
      const [info, settings] = await Promise.all([api.getInfo(), api.getSettings()]);
      state.info = info;
      state.settings = settings;
      state.launcherIcons = (info && info.launcherIcons) || {};
      state.peer.ip = settings.peerIp;
      if (api.getDiscovered) {
        try {
          state.discovered = (await api.getDiscovered()) || [];
        } catch {
          state.discovered = [];
        }
      }
      if (api.getLauncherIcons) {
        try {
          state.launcherIcons = (await api.getLauncherIcons()) || state.launcherIcons;
        } catch {
          // 启动器图标稍后通过事件补齐
        }
      }
      maybeAutoSelectPeer();

      const queryView = params.get('view');
      if (queryView && ['device', 'local', 'library', 'transfers', 'settings'].includes(queryView)) {
        state.view = queryView;
      }
      if (state.view === 'library') state.filter = params.get('filter') || 'all';

      renderAll();
      checkPeer(true);

      const scan = await api.scanGames(false);
      if (scan.ok) {
        state.games = scan.games;
        state.errors = scan.errors || [];
      }
      state.scanState = 'ready';

      const transfers = await api.listTransfers();
      state.transfers = {
        active: transfers.active || [],
        history: transfers.history || [],
      };
      renderAll();
    } catch (err) {
      state.scanState = 'ready';
      state.errors = [String(err.message || err)];
      renderAll();
    }

    state.peerTimer = setInterval(() => {
      if (document.hidden) return;
      checkPeer(true);
    }, 6000);
  }

  init();
})();
