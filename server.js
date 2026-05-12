const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const MAX_PLAYERS = 2;
const MAX_TOTAL = 4;
const BEATS = { rock: 'scissors', scissors: 'paper', paper: 'rock' };

const rooms = new Map();

function getRoom(code) {
  if (!rooms.has(code)) {
    rooms.set(code, { players: [], spectators: [], state: 'waiting', again: new Set() });
  }
  return rooms.get(code);
}

function computeResult(players) {
  if (players.length < 2) return null;
  const [a, b] = players;
  if (a.choice === b.choice) return { winnerId: null, text: '무승부' };
  if (BEATS[a.choice] === b.choice) return { winnerId: a.id, text: `${a.name} 승!` };
  return { winnerId: b.id, text: `${b.name} 승!` };
}

function publicState(room) {
  return {
    state: room.state,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      ready: p.choice !== null,
      choice: room.state === 'revealed' ? p.choice : null,
      againReady: room.again.has(p.id),
    })),
    spectators: room.spectators.map(s => ({ id: s.id, name: s.name })),
    result: room.state === 'revealed' ? computeResult(room.players) : null,
  };
}

function broadcast(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit('state', publicState(room));
}

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.emit('hello', { id: socket.id });

  socket.on('join', ({ code, name }) => {
    if (typeof code !== 'string' || typeof name !== 'string') return;
    code = code.trim().toUpperCase().slice(0, 12);
    name = name.trim().slice(0, 16);
    if (!code || !name) {
      socket.emit('error_msg', '이름과 방 코드를 입력하세요');
      return;
    }

    const room = getRoom(code);
    if (room.players.length + room.spectators.length >= MAX_TOTAL) {
      socket.emit('error_msg', '방이 꽉 찼어요 (최대 4명)');
      return;
    }

    socket.join(code);
    currentRoom = code;

    let role;
    if (room.players.length < MAX_PLAYERS) {
      room.players.push({ id: socket.id, name, choice: null });
      role = 'player';
    } else {
      room.spectators.push({ id: socket.id, name });
      role = 'spectator';
    }

    if (room.players.length === MAX_PLAYERS && room.state === 'waiting') {
      room.state = 'choosing';
    }

    socket.emit('joined', { role, code });
    broadcast(code);
  });

  socket.on('choose', (choice) => {
    if (!currentRoom) return;
    if (!['rock', 'paper', 'scissors'].includes(choice)) return;
    const room = rooms.get(currentRoom);
    if (!room || room.state !== 'choosing') return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    player.choice = choice;
    if (room.players.length === MAX_PLAYERS && room.players.every(p => p.choice)) {
      room.state = 'revealed';
    }
    broadcast(currentRoom);
  });

  socket.on('again', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room || room.state !== 'revealed') return;
    if (!room.players.some(p => p.id === socket.id)) return;
    room.again.add(socket.id);
    if (room.players.every(p => room.again.has(p.id))) {
      room.players.forEach(p => { p.choice = null; });
      room.again.clear();
      room.state = 'choosing';
    }
    broadcast(currentRoom);
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;

    const wasPlayer = room.players.some(p => p.id === socket.id);
    room.players = room.players.filter(p => p.id !== socket.id);
    room.spectators = room.spectators.filter(s => s.id !== socket.id);
    room.again.delete(socket.id);

    if (wasPlayer && room.spectators.length > 0 && room.players.length < MAX_PLAYERS) {
      const promoted = room.spectators.shift();
      room.players.push({ id: promoted.id, name: promoted.name, choice: null });
      io.to(promoted.id).emit('promoted');
    }

    if (room.players.length < MAX_PLAYERS) {
      room.players.forEach(p => { p.choice = null; });
      room.again.clear();
      room.state = 'waiting';
    }

    if (room.players.length === 0 && room.spectators.length === 0) {
      rooms.delete(currentRoom);
    } else {
      broadcast(currentRoom);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`RPS server listening on port ${PORT}`);
});
