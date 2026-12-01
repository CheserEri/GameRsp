'use strict';

const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');

const MAGIC = 'GameRsp';
const PROTOCOL = 1;
const DISCOVERY_PORT = 24801;
const MULTICAST_ADDRESS = '239.255.42.99';
const ANNOUNCE_INTERVAL = 3000;
const PEER_TTL = 12000;

function ipToInt(ip) {
  return ip
    .split('.')
    .reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0) >>> 0;
}

function intToIp(value) {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
}

class Discovery extends EventEmitter {
  constructor({ getSettings, getPort }) {
    super();
    this.getSettings = getSettings;
    this.getPort = getPort;
    this.socket = null;
    this.timer = null;
    this.pruneTimer = null;
    this.peers = new Map();
    this.lastSnapshot = '';
    this.broadcastAddresses = [];
  }

  async start() {
    this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.socket.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.socket.removeListener('error', onError);
        resolve();
      };
      this.socket.once('error', onError);
      this.socket.once('listening', onListening);
      this.socket.bind(DISCOVERY_PORT);
    });

    this.socket.on('error', () => {
      // 发现服务出错时不影响主传输服务
    });
    try {
      this.socket.setBroadcast(true);
    } catch {
      // 某些网络环境不允许广播
    }
    try {
      this.socket.addMembership(MULTICAST_ADDRESS);
    } catch {
      // 组播不可用时仍可依赖广播
    }

    this.socket.on('message', (message, rinfo) => this.handleMessage(message, rinfo));
    this.broadcastAddresses = this.computeBroadcastAddresses();
    this.announce('query');
    this.timer = setInterval(() => this.announce('announce'), ANNOUNCE_INTERVAL);
    this.pruneTimer = setInterval(() => this.prune(), 4000);
  }

  computeBroadcastAddresses() {
    // 127.0.0.1 方便同一台机器上的多个实例互相发现，也用于联调
    const addresses = new Set(['255.255.255.255', '127.0.0.1']);
    for (const group of Object.values(os.networkInterfaces())) {
      for (const item of group || []) {
        if (!item || item.family !== 'IPv4' || item.internal || !item.netmask) continue;
        try {
          const ip = ipToInt(item.address);
          const mask = ipToInt(item.netmask);
          const broadcast = ((ip & mask) | (~mask >>> 0)) >>> 0;
          addresses.add(intToIp(broadcast));
        } catch {
          // 忽略异常网卡
        }
      }
    }
    return [...addresses];
  }

  payload(type) {
    const settings = this.getSettings();
    return Buffer.from(
      JSON.stringify({
        app: MAGIC,
        proto: PROTOCOL,
        type,
        id: settings.deviceId || '',
        name: settings.deviceName || '',
        port: this.getPort() || 24800,
        receiveEnabled: Boolean(settings.receiveEnabled),
        ts: Date.now(),
      }),
      'utf8'
    );
  }

  sendTo(buffer, address) {
    if (!this.socket) return;
    try {
      this.socket.send(buffer, 0, buffer.length, DISCOVERY_PORT, address, () => {});
    } catch {
      // 单个地址发送失败不影响其他地址
    }
  }

  announce(type) {
    if (!this.socket) return;
    const buffer = this.payload(type);
    for (const address of this.broadcastAddresses) this.sendTo(buffer, address);
    this.sendTo(buffer, MULTICAST_ADDRESS);
  }

  handleMessage(message, rinfo) {
    if (!message || message.length > 4096) return;
    let data;
    try {
      data = JSON.parse(message.toString('utf8'));
    } catch {
      return;
    }
    if (!data || data.app !== MAGIC || data.proto !== PROTOCOL) return;

    const settings = this.getSettings();
    if (!data.id || data.id === settings.deviceId) return;

    if (data.type === 'bye') {
      if (this.peers.delete(data.id)) this.emitChange();
      return;
    }

    this.peers.set(data.id, {
      id: data.id,
      name: String(data.name || rinfo.address),
      ip: rinfo.address,
      port: Number(data.port) || 24800,
      receiveEnabled: Boolean(data.receiveEnabled),
      lastSeen: Date.now(),
    });
    this.emitChange();

    // 对方刚启动在找设备时，立即单播回复一次，减少等待
    if (data.type === 'query') {
      this.sendTo(this.payload('announce'), rinfo.address);
    }
  }

  list() {
    return [...this.peers.values()]
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'))
      .map((peer) => ({ ...peer }));
  }

  emitChange() {
    const snapshot = this.list();
    // lastSeen 每次广播都会变，只用稳定字段判断是否需要通知界面
    const key = snapshot
      .map((peer) => `${peer.id}|${peer.name}|${peer.ip}|${peer.port}|${peer.receiveEnabled}`)
      .join(';');
    if (key === this.lastSnapshot) return;
    this.lastSnapshot = key;
    this.emit('update', snapshot);
  }

  prune() {
    const now = Date.now();
    let changed = false;
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > PEER_TTL) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) this.emitChange();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.timer = null;
    this.pruneTimer = null;
    if (!this.socket) return;
    try {
      const bye = this.payload('bye');
      for (const address of this.broadcastAddresses) this.sendTo(bye, address);
      this.sendTo(bye, MULTICAST_ADDRESS);
    } catch {
      // 退出广播失败可忽略
    }
    try {
      this.socket.close();
    } catch {
      // 已关闭
    }
    this.socket = null;
  }
}

module.exports = { Discovery, DISCOVERY_PORT };
