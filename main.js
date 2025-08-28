const {app, BrowserWindow, ipcMain} = require('electron/main')
const path = require('node:path')

const dgram = require('dgram');
const WebSocket = require('ws');
const express = require('express');
const fs = require('fs');

// Конфигурация
const UDP_PORT = 14550;
const HTTP_PORT = 3000;
const ESP32_IP = '192.168.2.1';

// Создаем серверы
const udpServer = dgram.createSocket('udp4');
const httpServer = require('http').createServer(app);
const wss = new WebSocket.Server({ server: httpServer });
const clients = new Set();

const createWindow = () => {
    const win = new BrowserWindow({
        width : 800,
        heught: 600,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js')
        }
    })

    win.loadFile('index.html')
}

app.whenReady().then(() => {
    ipcMain.handle('ping', () => 'pong')
    createWindow()
    
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Улучшенный парсер MAVLink сообщений
function parseMAVLink(buffer) {
  if (buffer.length < 8) return null;
  if (buffer[0] !== 0xFE) return null;

  const len = buffer[1];
  const seq = buffer[2];
  const sysid = buffer[3];
  const compid = buffer[4];
  const msgId = buffer[5];
  const payload = buffer.slice(6, 6 + len);
  const crc = buffer.slice(6 + len, 8 + len);
  
  const MAV_MSG_TYPES = {
    1: 'SYS_STATUS',
    30: 'ATTITUDE',
    35: 'RC_CHANNELS_RAW',
    74: 'VFR_HUD'
  };

  const result = {
    msgId,
    type: MAV_MSG_TYPES[msgId] || `UNKNOWN_${msgId}`,
    sysid,
    compid
  };

  // SYS_STATUS (ID=1)
  if (msgId === 1) {
    result.sysStatus = {
      onboard_control_sensors_present: payload.readUInt32LE(0),
      onboard_control_sensors_enabled: payload.readUInt32LE(4),
      onboard_control_sensors_health: payload.readUInt32LE(8),
      load: payload.readUInt16LE(12),
      voltage_battery: payload.readUInt16LE(14) / 1000,
      current_battery: payload.readInt16LE(16) / 100,
      battery_remaining: payload.readInt8(18),
      drop_rate_comm: payload.readUInt16LE(19),
      errors_comm: payload.readUInt16LE(21),
      errors_count1: payload.readUInt16LE(23),
      errors_count2: payload.readUInt16LE(25),
      errors_count3: payload.readUInt16LE(27),
      errors_count4: payload.readUInt16LE(29)
    };
  }

  // ATTITUDE (ID=30)
  if (msgId === 30) {
    const PI = 3.14159;
    result.attitude = {
      time_boot_ms: payload.readUInt32LE(0),
      roll: payload.readFloatLE(4) * (180.0 / PI),
      pitch: payload.readFloatLE(8) * (-1.0) * (180.0 / PI),
      yaw: payload.readFloatLE(12) * (180.0 / PI),
      rollspeed: payload.readFloatLE(16),
      pitchspeed: payload.readFloatLE(20),
      yawspeed: payload.readFloatLE(24)
    };
  }

  // RC_CHANNELS_RAW (ID=35)
  if (msgId === 35) {
    result.rcChannels = {
      time_boot_ms: payload.readUInt32LE(0),
      port: payload.readUInt8(4),
      chan1_raw: payload.readUInt16LE(5),
      chan2_raw: payload.readUInt16LE(7),
      chan3_raw: payload.readUInt16LE(9),
      chan4_raw: payload.readUInt16LE(11),
      chan5_raw: payload.readUInt16LE(13),
      chan6_raw: payload.readUInt16LE(15),
      chan7_raw: payload.readUInt16LE(17),
      chan8_raw: payload.readUInt16LE(19),
      rssi: payload.readUInt8(21)
    };
  }

  // VFR_HUD (ID=74)
  if (msgId === 74) {
    result.vfrHud = {
      airspeed: payload.readFloatLE(0),
      groundspeed: payload.readFloatLE(4),
      heading: payload.readInt16LE(8),
      throttle: payload.readUInt16LE(10),
      alt: payload.readFloatLE(12),
      climb: payload.readFloatLE(16)
    };
  }

  return result;
}

// Обработка UDP-сообщений
udpServer.on('message', (msg, rinfo) => {
  try {
    const data = parseMAVLink(msg);
    if (data) {
      const jsonData = JSON.stringify(data);
      clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(jsonData);
        }
      });
    }
  } catch (e) {
    console.error('Error processing MAVLink message:', e);
  }
});

// Обработка WebSocket-подключений
wss.on('connection', (ws) => {
  clients.add(ws);
  console.log('New WebSocket client connected');

  // Отправка начальных значений
  ws.send(JSON.stringify({
    msgId: 0,
    type: 'INIT',
    attitude: { pitch: 0, roll: 0, yaw: 0 },
    vfrHud: { throttle: 0, alt: 0 }
  }));

  ws.on('error', (error) => {
    console.error('WebSocket error:', error);
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log('WebSocket client disconnected');
  });
});

// Запуск серверов
udpServer.bind(UDP_PORT, () => {
  console.log(`UDP server listening on port ${UDP_PORT}`);
});

httpServer.listen(HTTP_PORT, () => {
  console.log(`HTTP server running on http://localhost:${HTTP_PORT}`);
  console.log(`WebSocket server available on ws://localhost:${HTTP_PORT}`);
});

process.on('SIGINT', () => {
  console.log('Shutting down servers...');
  udpServer.close();
  wss.close();
  httpServer.close();
  process.exit();
});