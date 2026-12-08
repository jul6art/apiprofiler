// A Socket.IO server under the preload, and a client that sends it one event. Prints nothing but
// the end: the test reads the profiles the event opened.
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';

const server = createServer();
const io = new Server(server);
io.on('connection', (socket) => {
  socket.join('lobby');
  socket.on('chat', (text, ack) => {
    console.log(`chat: ${text}`);
    io.to('lobby').emit('reply', `echo ${text}`);
    ack('received');
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const client = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'] });
const reply = new Promise((resolve) => client.on('reply', resolve));
const ack = await client.emitWithAck('chat', 'hello');
console.log(JSON.stringify({ ack, reply: await reply }));
client.close();
await io.close();
