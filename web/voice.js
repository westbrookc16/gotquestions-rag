const start = document.querySelector('#send');
const stop = document.querySelector('#stop');
const status = document.querySelector('#status');
const audio = document.querySelector('#audio');
const answer = document.querySelector('#answer');
const signIn = document.querySelector('#signIn');
let active;

function end(message) {
  const connection = active;
  active = undefined;
  connection?.controller.abort();
  connection?.stream?.getTracks().forEach(track => track.stop());
  connection?.peer.close();
  audio.srcObject = null;
  start.hidden = false;
  stop.hidden = true;
  status.textContent = message;
}

async function lookup(question, signal) {
  const response = await fetch('/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, stream: false }),
    signal,
  });
  if (response.status === 401) {
    signIn.hidden = false;
    throw new Error('Sign in to use the pilot.');
  }
  if (!response.ok) throw new Error('Could not search the library.');
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  return result;
}

function showSources(question, result) {
  const heading = document.createElement('h2');
  heading.textContent = question;
  const text = document.createElement('p');
  text.textContent = result.answer;
  const list = document.createElement('ul');
  for (const source of result.sources) {
    const url = new URL(source.url, location.origin);
    if (url.protocol !== 'https:' || ![
      'www.gotquestions.org', 'gotquestions.org', 'www.bibleref.com', 'www.youtube.com',
    ].includes(url.hostname)) continue;
    const link = document.createElement('a');
    link.href = url.href;
    link.textContent = '[' + source.id + '] ' + source.question;
    const item = document.createElement('li');
    item.append(link);
    list.append(item);
  }
  answer.replaceChildren(heading, text, list);
}

async function handleEvent(connection, event) {
  if (active !== connection) return;
  if (event.type === 'error' || event.response?.status === 'failed') {
    end('The voice service reported an error. Start a new session to retry.');
    return;
  }
  if (event.type === 'input_audio_buffer.speech_started') {
    connection.turn++;
    connection.speechStoppedAt = undefined;
    connection.answerTiming = undefined;
    connection.lookupError = undefined;
    status.textContent = 'Listening…';
  }
  if (event.type === 'input_audio_buffer.speech_stopped') {
    connection.speechStoppedAt = performance.now();
    status.textContent = 'Thinking…';
  }
  if (event.type === 'response.created' &&
      event.response.metadata?.library_turn === String(connection.turn) && connection.answerTiming) {
    connection.answerTiming.responseId = event.response.id;
  }
  if (event.type === 'output_audio_buffer.started' && connection.answerTiming?.responseId &&
      connection.answerTiming.responseId === event.response_id) {
    const { lookupStartedAt, answerRequestedAt, backend } = connection.answerTiming;
    const now = performance.now();
    console.info('Voice answer timing (ms)', {
      ...backend,
      beforeLookupMs: Math.round(lookupStartedAt - connection.speechStoppedAt),
      lookupMs: Math.round(answerRequestedAt - lookupStartedAt),
      audioStartupMs: Math.round(now - answerRequestedAt),
      speechEndToAudioStartMs: Math.round(now - connection.speechStoppedAt),
    });
    connection.answerTiming = undefined;
  }
  if (event.type !== 'response.done' || event.response.status !== 'completed') return;
  const calls = event.response.output.filter(item => item.type === 'function_call');
  if (!calls.length) {
    status.textContent = connection.lookupError ?? 'Voice connected. Ask a question anytime.';
    return;
  }

  const turn = connection.turn;
  const lookupStartedAt = performance.now();
  status.textContent = 'Searching the library…';
  const results = await Promise.all(calls.map(async call => {
    try {
      if (call.name !== 'ask_library') throw new Error('Unknown search tool.');
      const { question } = JSON.parse(call.arguments);
      if (typeof question !== 'string' || !question.trim() || question.length > 1500) {
        throw new Error('The search question was invalid.');
      }
      const result = await lookup(question, connection.controller.signal);
      return { call, question, result };
    } catch (error) {
      return { call, error: error.message };
    }
  }));
  if (active !== connection || connection.channel.readyState !== 'open') return;
  const currentTurn = turn === connection.turn;
  if (currentTurn) {
    connection.lookupError = results.every(item => item.error)
      ? results[0].error
      : undefined;
    status.textContent = connection.lookupError ?? 'Preparing the spoken answer…';
  }
  for (const { call, question, result, error } of results) {
    if (currentTurn && result) showSources(question, result);
    connection.channel.send(JSON.stringify({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: call.call_id,
        output: JSON.stringify(currentTurn
          ? (result ? { answer: result.answer.replace(/\s*\[[0-9]{1,9}\]/g, '').trim() } : { error })
          : { error: 'The user started another turn.' }),
      },
    }));
  }
  if (currentTurn) {
    if (!connection.lookupError && connection.speechStoppedAt !== undefined) {
      connection.answerTiming = {
        lookupStartedAt,
        answerRequestedAt: performance.now(),
        backend: results.find(item => item.result)?.result.timings,
      };
    }
    connection.channel.send(JSON.stringify({
      type: 'response.create',
      response: {
        metadata: { library_turn: String(turn) },
        tool_choice: 'none',
        instructions: 'Read the latest library answer aloud as written, without a preamble or extra commentary. If the lookup returned an error, briefly explain it and invite the user to try again.',
      },
    }));
  }
}

start.addEventListener('click', async () => {
  const connection = {
    controller: new AbortController(),
    peer: new RTCPeerConnection(),
    turn: 0,
  };
  active = connection;
  const { peer, controller } = connection;
  start.hidden = true;
  stop.hidden = false;
  answer.replaceChildren();
  status.textContent = 'Connecting…';
  try {
    connection.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (controller.signal.aborted) {
      connection.stream.getTracks().forEach(track => track.stop());
      return;
    }
    for (const track of connection.stream.getAudioTracks()) peer.addTrack(track, connection.stream);
    peer.ontrack = ({ track, streams }) => {
      audio.srcObject = streams[0] ?? new MediaStream([track]);
      audio.play().catch(() => {
        if (active === connection) audio.controls = true;
      });
    };
    peer.onconnectionstatechange = () => {
      if (active === connection && peer.connectionState === 'failed') {
        end('The voice connection failed. Start a new session to retry.');
      }
    };
    const channel = connection.channel = peer.createDataChannel('oai-events');
    channel.onopen = () => {
      if (active === connection) status.textContent = 'Voice connected. Ask a question anytime.';
    };
    channel.onclose = () => {
      if (active === connection) end('The voice session ended.');
    };
    channel.onmessage = async ({ data }) => {
      try {
        await handleEvent(connection, JSON.parse(data));
      } catch {
        if (active === connection) end('The voice session could not continue. Start again to retry.');
      }
    };
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const response = await fetch('/voice/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sdp: offer.sdp }),
      signal: controller.signal,
    });
    if (response.status === 401) {
      signIn.hidden = false;
      throw new Error('Sign in to use the pilot.');
    }
    if (!response.ok) throw new Error('Could not start the voice session (' + response.status + ').');
    await peer.setRemoteDescription({ type: 'answer', sdp: await response.text() });
  } catch (error) {
    if (active === connection) end(error.message);
  }
});

stop.addEventListener('click', () => end('Microphone is off.'));
window.addEventListener('pagehide', () => end('Microphone is off.'));

