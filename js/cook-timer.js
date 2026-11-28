import { icon } from './icons.js';

/**
 * Timer de cozinha do modo Passo a Passo (forno, pré-aquecimento, descanso da massa…).
 *
 * - A contagem usa o horário de término (Date.now), não a soma de "ticks": o navegador
 *   desacelera intervalos em aba de fundo, mas o tempo restante continua certo.
 * - O alarme é gerado na hora pela Web Audio API (oscilador): nenhum arquivo de som é
 *   baixado e a CSP não precisa liberar mídia. O áudio é "destravado" no clique em
 *   Iniciar/Testar, porque os navegadores só tocam som depois de um gesto da pessoa.
 * - O timer continua correndo enquanto a pessoa troca de passo; o botão no topo mostra
 *   o tempo restante.
 */

export const TIMER_MAX_HOURS = 23;
const TICK_MS = 250;
const ALARM_SECONDS = 60;
const ALARM_PULSE_ON = 0.9;
const ALARM_PULSE_CYCLE = 1.25;
const PRESETS = [
  { minutes: 5, label: '5 min' },
  { minutes: 10, label: '10 min' },
  { minutes: 15, label: '15 min' },
  { minutes: 20, label: '20 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 45, label: '45 min' },
  { minutes: 60, label: '1 h' },
];

/** 754_000 ms → '12:34'; 3_754_000 → '1:02:34'. Arredonda para cima (00:00 só no fim). */
export function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 90 → '1 h 30 min'; 45 → '45 min'; 120 → '2 h'. */
export function describeMinutes(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours && minutes) return `${hours} h ${minutes} min`;
  return hours ? `${hours} h` : `${minutes} min`;
}

function clampInt(value, min, max) {
  const number = Number.parseInt(String(value), 10);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

/**
 * Sirene sintetizada: tom que sobe e desce, em pulsos, por até ALARM_SECONDS.
 *
 * `schedule(delay)` deixa a sirene programada no relógio do próprio áudio. Esse relógio
 * continua andando com a aba em segundo plano, então o som pode sair na hora certa
 * mesmo com o JavaScript desacelerado (ajuda no Android com a tela apagada; no iPhone o
 * navegador suspende o áudio e o alarme toca ao voltar para a página).
 */
function createAlarm() {
  let ctx = null;
  let current = null; // { siren, lfo, volume, start, end } no relógio do áudio
  let vibrateTimer = null;
  let vibrating = false;

  function unlock() {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      ctx ||= new AudioCtor();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch {
      ctx = null;
    }
    return ctx;
  }

  function stopSound() {
    if (!current) return;
    const { siren, lfo, volume } = current;
    current = null;
    try {
      volume.gain.cancelScheduledValues(0);
      volume.gain.value = 0;
      siren.stop();
      lfo.stop();
    } catch {
      // já tinha parado
    }
  }

  /** Programa a sirene para daqui a `delay` segundos (0 = agora), tocando por `seconds`. */
  function schedule(delay, seconds = ALARM_SECONDS) {
    stopSound();
    const audio = unlock();
    if (!audio) return;
    const start = audio.currentTime + Math.max(0.05, delay);
    const end = start + seconds;

    const siren = audio.createOscillator();
    siren.type = 'triangle';
    siren.frequency.value = 900;

    // LFO: varia a frequência entre ~550 e ~1250 Hz, o "uó-uó" de sirene.
    const lfo = audio.createOscillator();
    lfo.frequency.value = 1.6;
    const depth = audio.createGain();
    depth.gain.value = 350;
    lfo.connect(depth).connect(siren.frequency);

    const volume = audio.createGain();
    volume.gain.value = 0;
    volume.gain.setValueAtTime(0, start);
    for (let t = start; t < end; t += ALARM_PULSE_CYCLE) {
      volume.gain.setTargetAtTime(0.32, t, 0.01);
      volume.gain.setTargetAtTime(0, Math.min(t + ALARM_PULSE_ON, end), 0.02);
    }

    siren.connect(volume).connect(audio.destination);
    siren.start(start);
    lfo.start(start);
    siren.stop(end + 0.2);
    lfo.stop(end + 0.2);
    const entry = { siren, lfo, volume, start, end };
    current = entry;
    siren.addEventListener('ended', () => {
      if (current === entry) current = null;
    });
  }

  /** A sirene programada já começou e ainda não terminou? */
  function isSounding() {
    if (!current || !ctx || ctx.state !== 'running') return false;
    return ctx.currentTime >= current.start - 0.3 && ctx.currentTime < current.end;
  }

  /** Celular no silencioso: pelo menos vibra (onde houver suporte). */
  function vibrate(seconds = ALARM_SECONDS) {
    stopVibration();
    // Só depois de um toque na página: antes disso o navegador bloqueia a vibração.
    if (!navigator.vibrate || navigator.userActivation?.hasBeenActive === false) return;
    const pattern = [500, 250, 500, 250, 500];
    vibrating = true;
    navigator.vibrate(pattern);
    let elapsed = 0;
    vibrateTimer = setInterval(() => {
      elapsed += 2.5;
      if (elapsed >= seconds) {
        stopVibration();
        return;
      }
      navigator.vibrate(pattern);
    }, 2500);
  }

  function stopVibration() {
    if (vibrateTimer) {
      clearInterval(vibrateTimer);
      vibrateTimer = null;
    }
    if (vibrating) navigator.vibrate?.(0);
    vibrating = false;
  }

  /** Toca agora (fim do tempo detectado pelo JavaScript, ou "Testar som"). */
  function play(seconds = ALARM_SECONDS) {
    schedule(0, seconds);
    vibrate(seconds);
  }

  function stop() {
    stopSound();
    stopVibration();
  }

  function dispose() {
    stop();
    ctx?.close().catch(() => {});
    ctx = null;
  }

  return { unlock, schedule, isSounding, vibrate, play, stop, dispose, get supported() { return Boolean(window.AudioContext || window.webkitAudioContext); } };
}

/**
 * Liga o timer ao botão `trigger` (no topo do modo Passo a Passo).
 * Devolve `{ isActive, destroy }`: `isActive()` é true com timer correndo, pausado ou tocando.
 */
export function createCookTimer(trigger) {
  const alarm = createAlarm();
  let state = 'idle'; // idle | running | paused | ringing
  let durationMs = 0;
  let endAt = 0;
  let pausedRemaining = 0;
  let tick = null;
  let lastSetup = { hours: 0, minutes: 10 };

  const panel = document.createElement('dialog');
  panel.className = 'dialog cook-timer';
  panel.setAttribute('aria-labelledby', 'cook-timer-title');
  panel.innerHTML = `
    <div class="cook-timer__head">
      <h2 class="dialog__title" id="cook-timer-title">${icon('timer', { size: 22 })}Timer</h2>
      <button type="button" class="icon-btn" data-act="hide" aria-label="Fechar o timer">${icon('x')}</button>
    </div>

    <section class="cook-timer__view" data-view="setup">
      <p class="cook-timer__hint">Para o forno, o pré-aquecimento ou o que precisar. Ele continua contando enquanto você segue os passos.</p>
      <p class="cook-timer__note">${icon('info', { size: 16 })}<span>Para ouvir o alarme, deixe a tela ligada: com o celular bloqueado, o navegador pode atrasar ou segurar o som.</span></p>
      <div class="cook-timer__fields">
        <div class="cook-timer__field">
          <label for="cook-timer-hours">Horas</label>
          <div class="cook-timer__stepper">
            <button type="button" class="cook-timer__step" data-field="hours" data-delta="-1" aria-label="Menos uma hora">${icon('minus', { size: 20 })}</button>
            <input id="cook-timer-hours" class="cook-timer__input" type="number" inputmode="numeric" min="0" max="${TIMER_MAX_HOURS}" step="1" value="0" />
            <button type="button" class="cook-timer__step" data-field="hours" data-delta="1" aria-label="Mais uma hora">${icon('plus', { size: 20 })}</button>
          </div>
        </div>
        <div class="cook-timer__field">
          <label for="cook-timer-minutes">Minutos</label>
          <div class="cook-timer__stepper">
            <button type="button" class="cook-timer__step" data-field="minutes" data-delta="-1" aria-label="Menos um minuto">${icon('minus', { size: 20 })}</button>
            <input id="cook-timer-minutes" class="cook-timer__input" type="number" inputmode="numeric" min="0" max="59" step="1" value="10" />
            <button type="button" class="cook-timer__step" data-field="minutes" data-delta="1" aria-label="Mais um minuto">${icon('plus', { size: 20 })}</button>
          </div>
        </div>
      </div>
      <div class="cook-timer__presets" role="group" aria-label="Tempos rápidos">
        ${PRESETS.map((preset) => `<button type="button" class="cook-timer__preset" data-preset="${preset.minutes}">${preset.label}</button>`).join('')}
      </div>
      <p class="cook-timer__error" role="alert" hidden></p>
      <div class="cook-timer__actions">
        <button type="button" class="btn btn--ghost" data-act="test">${icon('bell', { size: 18 })}Testar som</button>
        <button type="button" class="btn btn--primary" data-act="start">${icon('play', { size: 18 })}Iniciar</button>
      </div>
    </section>

    <section class="cook-timer__view" data-view="active" hidden>
      <p class="cook-timer__display" role="timer" aria-atomic="true"></p>
      <progress class="cook-timer__progress" max="1000" value="0" aria-label="Tempo decorrido"></progress>
      <p class="cook-timer__status"></p>
      <div class="cook-timer__controls">
        <button type="button" class="btn btn--soft" data-act="add">${icon('plus', { size: 18 })}1 min</button>
        <button type="button" class="btn btn--soft" data-act="toggle"></button>
        <button type="button" class="btn btn--ghost cook-timer__cancel" data-act="cancel">${icon('x', { size: 18 })}Cancelar</button>
      </div>
      <button type="button" class="btn btn--primary cook-timer__back" data-act="hide">Voltar à receita</button>
    </section>

    <section class="cook-timer__view cook-timer__ringing" data-view="ringing" hidden>
      <span class="cook-timer__bell" aria-hidden="true">${icon('bell', { size: 44 })}</span>
      <p class="cook-timer__done-title">Tempo esgotado!</p>
      <p class="cook-timer__done-text"></p>
      <button type="button" class="btn btn--primary cook-timer__stop" data-act="dismiss">Parar alarme</button>
      <button type="button" class="btn btn--ghost" data-act="again">Novo timer</button>
    </section>
    <p class="sr-only" aria-live="assertive" data-announce></p>
  `;
  document.body.appendChild(panel);

  const hoursInput = panel.querySelector('#cook-timer-hours');
  const minutesInput = panel.querySelector('#cook-timer-minutes');
  const errorText = panel.querySelector('.cook-timer__error');
  const display = panel.querySelector('.cook-timer__display');
  const progress = panel.querySelector('.cook-timer__progress');
  const status = panel.querySelector('.cook-timer__status');
  const toggleButton = panel.querySelector('[data-act="toggle"]');
  const doneText = panel.querySelector('.cook-timer__done-text');
  const announce = panel.querySelector('[data-announce]');
  const testButton = panel.querySelector('[data-act="test"]');
  testButton.hidden = !alarm.supported;

  const remaining = () => (state === 'paused' ? pausedRemaining : Math.max(0, endAt - Date.now()));
  const inputs = { hours: hoursInput, minutes: minutesInput };
  const limits = { hours: TIMER_MAX_HOURS, minutes: 59 };

  function readSetup() {
    return {
      hours: clampInt(hoursInput.value, 0, TIMER_MAX_HOURS),
      minutes: clampInt(minutesInput.value, 0, 59),
    };
  }

  function writeSetup({ hours, minutes }) {
    hoursInput.value = String(hours);
    minutesInput.value = String(minutes);
    errorText.hidden = true;
  }

  function showView(name) {
    panel.querySelectorAll('[data-view]').forEach((view) => {
      view.hidden = view.dataset.view !== name;
    });
  }

  function renderTrigger() {
    const active = state !== 'idle';
    trigger.classList.toggle('is-active', active);
    trigger.classList.toggle('is-paused', state === 'paused');
    trigger.classList.toggle('is-ringing', state === 'ringing');
    const label = trigger.querySelector('.step-mode__timer-text');
    if (state === 'ringing') {
      label.textContent = 'Tempo!';
      trigger.setAttribute('aria-label', 'Tempo esgotado: abrir o timer');
    } else if (active) {
      const text = formatRemaining(remaining());
      label.textContent = text;
      trigger.setAttribute('aria-label', `Timer${state === 'paused' ? ' pausado' : ''}: faltam ${text}. Abrir o timer`);
    } else {
      label.textContent = 'Timer';
      trigger.setAttribute('aria-label', 'Abrir o timer');
    }
  }

  function renderActive() {
    const left = remaining();
    display.textContent = formatRemaining(left);
    progress.value = durationMs ? Math.round(((durationMs - left) / durationMs) * 1000) : 0;
    if (state === 'paused') {
      status.textContent = 'Pausado';
      toggleButton.innerHTML = `${icon('play', { size: 18 })}Continuar`;
    } else {
      const at = new Date(endAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      status.textContent = `Termina às ${at}`;
      toggleButton.innerHTML = `${icon('pause', { size: 18 })}Pausar`;
    }
    display.classList.toggle('is-paused', state === 'paused');
  }

  function render() {
    renderTrigger();
    if (state === 'idle') showView('setup');
    else if (state === 'ringing') showView('ringing');
    else {
      showView('active');
      renderActive();
    }
  }

  function stopTicking() {
    if (tick) clearInterval(tick);
    tick = null;
  }

  function onTick() {
    if (state !== 'running') return;
    if (Date.now() >= endAt) {
      ring();
      return;
    }
    renderTrigger();
    if (panel.open) renderActive();
  }

  function startTicking() {
    stopTicking();
    tick = setInterval(onTick, TICK_MS);
  }

  /** Deixa a sirene programada para o fim do tempo (ou desprograma, se não está correndo). */
  function syncAlarm() {
    if (state === 'running') alarm.schedule(remaining() / 1000);
    else if (state !== 'ringing') alarm.stop();
  }

  function ring() {
    stopTicking();
    state = 'ringing';
    doneText.textContent = `Seu timer de ${describeMinutes(Math.round(durationMs / 60000))} terminou.`;
    // Se a sirene programada já está tocando (tela apagada, aba de fundo), só segue com ela.
    if (alarm.isSounding()) alarm.vibrate();
    else alarm.play();
    render();
    announce.textContent = 'Tempo esgotado!';
    if (!panel.open) panel.showModal();
    panel.querySelector('[data-act="dismiss"]').focus();
  }

  function start() {
    const setup = readSetup();
    writeSetup(setup);
    const totalMinutes = setup.hours * 60 + setup.minutes;
    if (totalMinutes < 1) {
      errorText.textContent = 'Escolha pelo menos 1 minuto.';
      errorText.hidden = false;
      minutesInput.focus();
      return;
    }
    alarm.unlock(); // gesto da pessoa: libera o som para tocar no fim
    lastSetup = setup;
    durationMs = totalMinutes * 60_000;
    endAt = Date.now() + durationMs;
    state = 'running';
    startTicking();
    syncAlarm();
    render();
    announce.textContent = `Timer de ${describeMinutes(totalMinutes)} iniciado.`;
    toggleButton.focus();
  }

  function reset() {
    stopTicking();
    alarm.stop();
    state = 'idle';
    durationMs = 0;
    writeSetup(lastSetup);
    render();
  }

  panel.addEventListener('click', (event) => {
    if (event.target === panel) {
      panel.close();
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;

    if (button.dataset.preset) {
      const minutes = Number(button.dataset.preset);
      writeSetup({ hours: Math.floor(minutes / 60), minutes: minutes % 60 });
      return;
    }
    if (button.dataset.field) {
      const field = button.dataset.field;
      const input = inputs[field];
      const next = clampInt(input.value, 0, limits[field]) + Number(button.dataset.delta);
      // Minutos dão a volta (59 → 0 e 0 → 59), como num relógio; horas param nos limites.
      input.value = String(field === 'minutes' ? (next + 60) % 60 : Math.min(limits.hours, Math.max(0, next)));
      errorText.hidden = true;
      return;
    }

    switch (button.dataset.act) {
      case 'hide':
        panel.close();
        break;
      case 'test':
        alarm.play(1.2);
        break;
      case 'start':
        start();
        break;
      case 'toggle':
        if (state === 'running') {
          pausedRemaining = remaining();
          state = 'paused';
          stopTicking();
        } else if (state === 'paused') {
          alarm.unlock();
          endAt = Date.now() + pausedRemaining;
          state = 'running';
          startTicking();
        }
        syncAlarm();
        render();
        break;
      case 'add':
        durationMs += 60_000;
        if (state === 'paused') pausedRemaining += 60_000;
        else endAt += 60_000;
        syncAlarm();
        render();
        break;
      case 'cancel':
        reset();
        panel.querySelector('[data-act="start"]').focus();
        break;
      case 'dismiss':
        reset();
        panel.close();
        break;
      case 'again':
        reset();
        panel.querySelector('[data-act="start"]').focus();
        break;
      default:
        break;
    }
  });

  // Enter num campo inicia; ao sair do campo, corrige valor fora da faixa.
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches('.cook-timer__input')) {
      event.preventDefault();
      start();
    }
    // As setas não podem trocar o passo da receita por trás do timer.
    event.stopPropagation();
  });
  panel.addEventListener('focusout', (event) => {
    if (event.target.matches('.cook-timer__input')) writeSetup(readSetup());
  });

  // Fechar o painel com o alarme tocando também desliga o alarme.
  panel.addEventListener('close', () => {
    if (state === 'ringing') reset();
    trigger.focus({ preventScroll: true });
  });

  // Ao voltar para a aba, atualiza na hora (o intervalo pode ter sido desacelerado).
  const onVisibility = () => {
    if (document.visibilityState === 'visible') onTick();
  };
  document.addEventListener('visibilitychange', onVisibility);

  trigger.addEventListener('click', () => {
    render();
    panel.showModal();
    const focusTarget =
      state === 'idle'
        ? minutesInput
        : state === 'ringing'
          ? panel.querySelector('[data-act="dismiss"]')
          : toggleButton;
    focusTarget.focus();
  });

  render();

  return {
    isActive: () => state !== 'idle',
    destroy() {
      stopTicking();
      alarm.dispose();
      document.removeEventListener('visibilitychange', onVisibility);
      if (panel.open) panel.close();
      panel.remove();
    },
  };
}
