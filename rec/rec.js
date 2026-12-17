/* Optional recorder and audio editor. Committed audio uses the Studio format. */
(() => {
  'use strict';

  const maxRecordingSeconds = 60;
  const maxAudioBytes = 30e6;
  const maxRanges = 256;
  const clamp = (value, least, most) => Math.max(least, Math.min(most, value));

  function node(tag, props = {}, text) {
    const element = Object.assign(document.createElement(tag), props);
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(text, onclick, className = '') {
    return node('button', {type: 'button', onclick, className}, text);
  }

  function group(...children) {
    const row = node('div', {className: 'rec-row'});
    row.append(...children);
    return row;
  }

  function setUpDialog(title) {
    const dialog = node('dialog', {className: 'rec-dialog'});
    const body = node('div', {className: 'rec-content'});
    const footer = node('footer', {className: 'rec-footer'});
    const status = node('p', {className: 'rec-status'});
    status.setAttribute('role', 'status');
    dialog.setAttribute('aria-label', title);
    dialog.append(node('h2', {}, title), body, status, footer);
    const close = () => dialog.close();
    footer.append(button('閉じる', close));
    const report = (text, error = false) => {
      status.textContent = text;
      status.classList.toggle('warning', error);
    };
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('close', () => {
      window.removeEventListener('pagehide', close);
      dialog.remove();
    }, {once: true});
    window.addEventListener('pagehide', close, {once: true});
    document.body.append(dialog);
    return {dialog, body, footer, report, close};
  }

  // Each range is an interval of sample frames in the original recording.
  function schedule(context, buffer, ranges, start) {
    let position = 0;
    return ranges.map(([from, to]) => {
      const onset = start + position / buffer.sampleRate;
      const duration = (to - from) / buffer.sampleRate;
      const fade = Math.min(.004, duration / 4);
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.connect(gain).connect(context.destination);
      gain.gain.setValueAtTime(0, onset);
      gain.gain.linearRampToValueAtTime(1, onset + fade);
      gain.gain.setValueAtTime(1, onset + duration - fade);
      gain.gain.linearRampToValueAtTime(0, onset + duration);
      source.start(onset, from / buffer.sampleRate, duration);
      source.addEventListener('ended', () => { source.disconnect(); gain.disconnect(); }, {once: true});
      position += to - from;
      return source;
    });
  }

  function previewFor(dialog, report) {
    let context, activeButton, label, sources = [];
    let request = 0;
    function stop() {
      request++;
      for (const source of sources) source.stop();
      sources = [];
      if (activeButton) activeButton.textContent = label;
      activeButton = null;
    }
    dialog.addEventListener('close', () => {
      stop();
      if (context) context.close().catch(() => {});
    }, {once: true});
    return {
      stop,
      async play(control, buffer, ranges) {
        const wasPlaying = activeButton === control;
        stop();
        if (wasPlaying) return;
        const id = request;
        activeButton = control;
        label = control.textContent;
        control.textContent = '試聴を停止';
        try {
          context ??= new AudioContext();
          await context.resume();
          if (id !== request || !dialog.open) return;
          sources = schedule(context, buffer, ranges, context.currentTime + .02);
          sources.at(-1).addEventListener('ended', () => { if (id === request) stop(); }, {once: true});
        } catch (error) {
          if (id !== request) return;
          stop();
          report('試聴できませんでした。' + error.message, true);
        }
      }
    };
  }

  function bindUndo(dialog, undo) {
    function onKey(event) {
      if (!dialog.open || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
          event.isComposing || event.key.toLowerCase() !== 'z' || undo.disabled) return;
      event.preventDefault();
      undo.click();
    }
    // Rebuilding the split buttons can temporarily move focus to the document.
    document.addEventListener('keydown', onKey, true);
    dialog.addEventListener('close', () => document.removeEventListener('keydown', onKey, true), {once: true});
  }

  function clickedFrame(canvas, event, length) {
    const box = canvas.getBoundingClientRect();
    return clamp(Math.floor((event.clientX - box.left) / box.width * length), 0, length - 1);
  }

  function openRecorder(commit) {
    const {dialog, body, footer, report, close} = setUpDialog('マイクで録音');
    const preview = previewFor(dialog, report);
    let phase = 'idle', stream, recorder, ticker, limit, take;
    const clock = node('span', {className: 'rec-clock'}, '0.0 秒');
    const start = button('録音開始', record, 'primary');
    const stop = button('録音を停止', () => {
      if (recorder?.state !== 'recording') return;
      setPhase('processing', '録音を処理しています…');
      recorder.stop();
    }, 'danger');
    const listen = button('試聴', () => preview.play(listen, take.buffer, [[0, take.buffer.length]]));
    const use = button('この録音を使う', () => {
      try {
        commit(take.audio, '録音を台詞に追加しました。');
        close();
      } catch (error) { report(error.message, true); }
    }, 'primary');
    body.append(group(clock, start, stop, listen));
    footer.prepend(use);

    function setPhase(next, message, error = false) {
      phase = next;
      const idle = phase === 'idle';
      start.hidden = phase === 'recording';
      start.disabled = !idle;
      start.textContent = take ? '録り直す' : '録音開始';
      stop.hidden = phase !== 'recording';
      listen.hidden = use.hidden = !take;
      listen.disabled = use.disabled = !idle;
      report(message, error);
    }

    function release() {
      clearInterval(ticker);
      clearTimeout(limit);
      const active = recorder;
      recorder = null;
      if (active && active.state !== 'inactive') active.stop();
      stream?.getTracks().forEach(track => track.stop());
      stream = null;
    }
    dialog.addEventListener('close', release, {once: true});

    async function record() {
      if (phase !== 'idle') return;
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        report('マイク録音には、Chrome または Edge で HTTPS か localhost から開いてください。', true);
        return;
      }
      preview.stop();
      setPhase('requesting', 'マイクの使用許可を確認しています…');
      try {
        const input = await navigator.mediaDevices.getUserMedia({audio: true});
        if (!dialog.open) {
          input.getTracks().forEach(track => track.stop());
          return;
        }
        stream = input;
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
          .find(type => MediaRecorder.isTypeSupported(type));
        const active = new MediaRecorder(stream, mimeType ? {mimeType} : undefined);
        const chunks = [];
        recorder = active;
        active.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        active.onerror = () => {
          if (recorder !== active) return;
          release();
          if (dialog.open) setPhase('idle', '録音に失敗しました。マイクを確認して、もう一度お試しください。', true);
        };
        active.onstop = async () => {
          if (recorder !== active) return;
          release();
          if (!dialog.open) return;
          setPhase('processing', '録音を処理しています…');
          try {
            if (!chunks.length) throw Error('音声データが空です。');
            const type = (active.mimeType || chunks[0].type).split(';')[0] || 'audio/webm';
            const extension = {'audio/mp4': 'm4a', 'audio/ogg': 'ogg'}[type] || 'webm';
            const file = new File(chunks, 'マイク録音.' + extension, {type});
            const audio = await Studio.loadAudio(file);
            const {buffer} = await Studio.readAudio(audio);
            if (!dialog.open) return;
            take = {audio, buffer};
            clock.textContent = audio.duration.toFixed(1) + ' 秒';
            setPhase('idle', '試聴してから台詞に追加できます。');
          } catch (error) {
            if (dialog.open) setPhase('idle', error.message, true);
          }
        };
        active.start();
        const begin = performance.now();
        clock.textContent = '0.0 秒';
        setPhase('recording', '録音中');
        stop.focus();
        ticker = setInterval(() => {
          clock.textContent = (Math.min(maxRecordingSeconds, (performance.now() - begin) / 1000)).toFixed(1) + ' 秒';
        }, 100);
        limit = setTimeout(() => stop.click(), maxRecordingSeconds * 1000);
      } catch (error) {
        release();
        if (!dialog.open) return;
        const explanations = {
          NotAllowedError: 'マイクの使用が許可されていません。ブラウザのマイク設定を確認してください。',
          NotFoundError: 'マイクが見つかりません。入力機器を接続してください。',
          NotReadableError: 'マイクを使用できません。接続や他のアプリの使用状況を確認してください。'
        };
        setPhase('idle', explanations[error.name] || '録音を開始できませんでした。' + error.message, true);
      }
    }
    setPhase('idle', '1回につき最長60秒まで録音できます。');
    dialog.showModal();
  }

  function restore(value, readAudioFields) {
    if (!Array.isArray(value?.ranges) || !value.ranges.length || value.ranges.length > maxRanges) return;
    let previousEnd = 0;
    for (const range of value.ranges) {
      if (!Array.isArray(range) || range.length !== 2) return;
      const [from, to] = range;
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < previousEnd || from >= to) return;
      previousEnd = to;
    }
    const original = readAudioFields(value.original);
    if (original && original.data.length <= 42e6) return {original, ranges: value.ranges};
  }

  function wavePeaks(buffer, width, length = buffer.length) {
    const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
    const peaks = new Float32Array(width);
    for (let x = 0; x < width; x++) {
      const from = Math.floor(x / width * length);
      const end = Math.max(from + 1, Math.floor((x + 1) / width * length));
      const step = Math.max(1, Math.floor((end - from) / 128));
      for (const channel of channels) {
        for (let i = from; i < end; i += step) peaks[x] = Math.max(peaks[x], Math.abs(channel[i]));
      }
    }
    return peaks;
  }

  function drawWave(canvas, peaks, ranges, selection, length, splitFrames = []) {
    const context = canvas.getContext('2d');
    const {width, height} = canvas;
    const shade = ([from, to], tint) => {
      context.fillStyle = tint;
      context.fillRect(from / length * width, 0, (to - from) / length * width, height);
    };
    context.clearRect(0, 0, width, height);
    ranges.forEach((range, index) => shade(range, splitFrames.length && index % 2 ? '#303354' : '#234139'));
    if (selection.length === 2) shade(selection, '#7c62ad50');
    context.fillStyle = '#e1d0ff';
    peaks.forEach((peak, x) => {
      const amplitude = Math.max(1, peak * height * .43);
      context.fillRect(x, height / 2 - amplitude, 1, amplitude * 2);
    });
    context.fillStyle = '#c5a9fc';
    for (const edge of selection) context.fillRect(clamp(edge / length * width, 0, width - 1), 0, 1, height);
    context.fillStyle = '#f9d680';
    for (const frame of splitFrames) context.fillRect(clamp(frame / length * width, 0, width - 2), 0, 2, height);
  }

  function waveFile(buffer, name, from = 0, to = buffer.length) {
    const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
    const block = channels.length * 2;
    const data = new DataView(new ArrayBuffer(44 + (to - from) * block));
    function tag(offset, text) {
      for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i));
    }
    tag(0, 'RIFF');
    data.setUint32(4, data.byteLength - 8, true);
    tag(8, 'WAVEfmt ');
    data.setUint32(16, 16, true);
    data.setUint16(20, 1, true);
    data.setUint16(22, channels.length, true);
    data.setUint32(24, buffer.sampleRate, true);
    data.setUint32(28, buffer.sampleRate * block, true);
    data.setUint16(32, block, true);
    data.setUint16(34, 16, true);
    tag(36, 'data');
    data.setUint32(40, data.byteLength - 44, true);
    let offset = 44;
    for (let i = from; i < to; i++) {
      for (const channel of channels) {
        const sample = clamp(channel[i], -1, 1);
        data.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
        offset += 2;
      }
    }
    return new File([data], name, {type: 'audio/wav'});
  }

  function sameRanges(first, second) {
    return first.length === second.length && first.every(([a, b], i) => a === second[i][0] && b === second[i][1]);
  }

  async function openCutter(audio, commit) {
    const {dialog, body, footer, report, close} = setUpDialog('音声をカット');
    const preview = previewFor(dialog, report);
    report('波形を読み込んでいます…');
    dialog.showModal();
    try {
      const original = audio.rec?.original || audio;
      const {buffer} = await Studio.readAudio(original);
      if (!dialog.open) return;
      const {sampleRate: rate, length} = buffer;
      const full = [[0, length]];
      const stored = audio.rec?.ranges.map(([from, to]) => [
        clamp(Math.round(from * rate), 0, length),
        clamp(Math.round(to * rate), 0, length)
      ]).filter(([from, to]) => from < to);
      const initial = stored?.length ? stored : full;
      let ranges = initial;
      let selection = [...initial[0]];
      selection[1] = initial.at(-1)[1];
      const history = [];
      const canvas = node('canvas', {width: 640, height: 112});
      canvas.setAttribute('aria-hidden', 'true');
      const wave = node('div', {className: 'rec-wave'});
      wave.append(canvas);
      const peaks = wavePeaks(buffer, canvas.width);
      const summary = node('p', {className: 'rec-summary'});
      const help = node('p', {className: 'rec-help'}, '波形をクリックすると、前後に指定秒数の半分ずつを削除します。Shift＋クリックで区間を試聴、Ctrl+Z で元に戻します。');
      const durationFrames = () => ranges.reduce((frames, [from, to]) => frames + to - from, 0);
      const keep = button('選択範囲だけ残す', () => cut(true));
      const remove = button('選択範囲を削除', () => cut(false));
      function remember() {
        history.push({ranges, selection: [...selection]});
      }
      const undo = button('元に戻す', () => {
        preview.stop();
        ({ranges, selection} = history.pop());
        report('');
        update();
      });
      bindUndo(dialog, undo);
      const reset = button('原音に戻す', () => setRanges(full, true));
      const listenSelection = button('選択範囲を試聴', () => preview.play(listenSelection, buffer, [selection]));
      const listenResult = button('編集後を試聴', () => preview.play(listenResult, buffer, ranges));
      let part;
      const listenPart = button('クリックした区間を試聴', () => preview.play(listenPart, buffer, [part]));
      listenPart.hidden = true;
      canvas.onclick = event => {
        if (listenResult.disabled) return;
        const frame = clickedFrame(canvas, event, length);
        if (!event.shiftKey) {
          if (!deleteSeconds.reportValidity()) return;
          const frames = Math.round(deleteSeconds.valueAsNumber * rate);
          const start = frame - Math.floor(frames / 2);
          cut(false, [Math.max(0, start), Math.min(length, start + frames)]);
          return;
        }
        const edges = [0, ...ranges.flat(), ...selection, length].sort((a, b) => a - b);
        const end = edges.findIndex(edge => edge > frame);
        preview.stop();
        listenPart.hidden = false;
        part = [edges[end - 1], edges[end]];
        listenPart.click();
      };
      const apply = button('台詞に反映', save, 'primary');
      const bounds = ['開始', '終了'].map((label, index) => {
        const thumb = node('input', {type: 'range', min: 0, max: length, step: 1});
        thumb.setAttribute('aria-label', label + '位置');
        const field = node('label', {className: 'field'});
        const seconds = node('input', {type: 'number', min: 0, max: buffer.duration, step: .001});
        field.append(node('span', {}, label + '（秒）'), seconds);
        let dragging = false;
        const select = value => {
          preview.stop();
          const next = index === 0 ? clamp(value, 0, selection[1] - 1) : clamp(value, selection[0] + 1, length);
          if (next !== selection[index] && !dragging) remember();
          selection[index] = next;
          update();
        };
        thumb.oninput = () => {
          select(thumb.valueAsNumber);
          dragging = true;
        };
        thumb.onchange = thumb.onblur = () => { dragging = false; };
        thumb.onkeydown = event => {
          const direction = {ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1}[event.key];
          if (!direction) return;
          event.preventDefault();
          select(selection[index] + direction * Math.max(1, Math.round(rate * (event.shiftKey ? .1 : .01))));
        };
        seconds.onchange = () => Number.isFinite(seconds.valueAsNumber) ? select(Math.round(seconds.valueAsNumber * rate)) : update();
        wave.append(thumb);
        return {thumb, field, seconds};
      });
      const timeFields = node('div', {className: 'rec-times'});
      timeFields.append(...bounds.map(bound => bound.field));
      const durationField = node('label', {className: 'field'});
      const deleteSeconds = node('input', {type: 'number', min: .1, step: .1, value: '1.0', required: true});
      durationField.append(node('span', {}, '削除する長さ（秒）'), deleteSeconds);
      const spanHint = node('span', {className: 'rec-help'});
      function showSpan() {
        const half = (deleteSeconds.valueAsNumber / 2).toFixed(2);
        spanHint.textContent = deleteSeconds.validity.valid
          ? `クリック位置の前 ${half} 秒・後 ${half} 秒`
          : '0.1秒単位で入力してください。';
      }
      deleteSeconds.oninput = showSpan;
      showSpan();
      const deleteRow = group(durationField, spanHint);
      body.append(help, wave, timeFields, deleteRow, summary, group(keep, remove, undo, reset), group(listenSelection, listenResult, listenPart));
      footer.prepend(apply);
      const controls = [...dialog.querySelectorAll('button, input')].filter(control => control.textContent !== '閉じる');

      function update() {
        listenPart.hidden = true;
        drawWave(canvas, peaks, ranges, selection, length);
        bounds.forEach(({thumb, seconds}, index) => {
          const time = (selection[index] / rate).toFixed(3);
          thumb.value = selection[index];
          thumb.setAttribute('aria-valuetext', time + ' 秒');
          seconds.value = time;
        });
        summary.textContent = '編集後 ' + (durationFrames() / rate).toFixed(2) + ' 秒 ／ 原音 ' + buffer.duration.toFixed(2) + ' 秒';
        undo.disabled = !history.length;
        reset.disabled = sameRanges(ranges, full);
        apply.disabled = sameRanges(ranges, initial);
      }

      function setRanges(next, resetSelection = false) {
        preview.stop();
        if (next.reduce((frames, [from, to]) => frames + to - from, 0) <= rate * .001) {
          report('音声が残るように範囲を選んでください。', true);
          return;
        }
        if (next.length > maxRanges) {
          report('音声をこれ以上細かく分けることはできません。', true);
          return;
        }
        if (!sameRanges(ranges, next)) {
          remember();
          if (resetSelection) selection = [0, length];
          ranges = next;
          update();
        }
        report('');
      }

      function cut(keepSelection, [a, b] = selection) {
        const next = ranges.flatMap(([from, to]) => keepSelection
          ? [[Math.max(from, a), Math.min(to, b)]]
          : [[from, Math.min(to, a)], [Math.max(from, b), to]]);
        setRanges(next.filter(([from, to]) => from < to));
      }

      async function save() {
        preview.stop();
        const disabled = controls.map(control => control.disabled);
        controls.forEach(control => { control.disabled = true; });
        report('編集した音声を処理しています…');
        try {
          let edited = original;
          if (!sameRanges(ranges, full)) {
            const channels = Math.min(2, buffer.numberOfChannels);
            const frames = durationFrames();
            if (44 + frames * channels * 2 > maxAudioBytes) throw Error('編集後の音声が30MBを超えます。残す範囲を短くしてください。');
            const output = new OfflineAudioContext(channels, frames, rate);
            schedule(output, buffer, ranges, 0);
            const pcm = await output.startRendering();
            if (!dialog.open) return;
            const name = original.name.replace(/\.[^.]+$/, '') + '（カット済み）.wav';
            edited = await Studio.loadAudio(waveFile(pcm, name));
            edited.rec = {original, ranges: ranges.map(([from, to]) => [from / rate, to / rate])};
          }
          if (!dialog.open) return;
          commit(edited, '編集した音声を台詞に反映しました。');
          close();
        } catch (error) {
          if (dialog.open) report(error.message, true);
        } finally {
          controls.forEach((control, index) => { control.disabled = disabled[index]; });
        }
      }

      update();
      report('');
      bounds[0].thumb.focus();
    } catch (error) {
      if (dialog.open) report('波形を読み込めませんでした。' + error.message, true);
    }
  }

  async function openSplitter(audio, playableMs, commit, collect) {
    const {dialog, body, footer, report, close} = setUpDialog('音声を分割');
    const preview = previewFor(dialog, report);
    report('波形を読み込んでいます…');
    dialog.showModal();
    try {
      const {buffer} = await Studio.readAudio(audio);
      if (!dialog.open) return;
      const rate = buffer.sampleRate;
      const endMs = Math.floor(buffer.duration * 1000 + 1e-8);
      if (endMs < 2) {
        report('音声が短すぎるため、分割できません。', true);
        return;
      }
      const frameAt = ms => Math.round(ms * rate / 1000);
      const positions = [];
      const history = [];
      const undo = button('元に戻す', () => {
        preview.stop();
        const {index, ms, removed} = history.pop();
        if (removed) positions.splice(index, 0, ms);
        else positions.splice(index, 1);
        seconds.value = (ms / 1000).toFixed(3);
        render();
        report('');
      });
      bindUndo(dialog, undo);
      const ranges = () => {
        const edges = [0, ...positions.map(frameAt), buffer.length];
        return edges.slice(1).map((end, index) => [edges[index], end]);
      };
      const partName = index => positions.length === 1 ? ['前半', '後半'][index] : `${index + 1}番`;
      const canvas = node('canvas', {width: 640, height: 112});
      canvas.setAttribute('aria-hidden', 'true');
      const wave = node('div', {className: 'rec-wave rec-split-wave'});
      wave.append(canvas);
      const peaks = wavePeaks(buffer, canvas.width);
      const field = node('label', {className: 'field'});
      const seconds = node('input', {type: 'number', min: .001, max: (endMs - 1) / 1000, step: .001,
        value: (Math.floor(endMs / 2) / 1000).toFixed(3)});
      field.append(node('span', {}, '分割位置（秒）'), seconds);
      const add = button('分割位置を追加', addField);
      const points = node('div', {className: 'rec-split-points'});
      points.setAttribute('role', 'group');
      points.setAttribute('aria-label', '分割位置一覧');
      const summary = node('p', {className: 'rec-summary'});
      summary.setAttribute('aria-live', 'polite');
      const previewField = node('label', {className: 'field'});
      const partPicker = node('select', {onchange: preview.stop});
      previewField.append(node('span', {}, '試聴する区間'), partPicker);
      const listen = button('区間を試聴', () => preview.play(listen, buffer, [ranges()[partPicker.selectedIndex]]));
      const positionRow = group(field, add, undo);
      const previewRow = group(previewField, listen);
      positionRow.classList.add('rec-split-inputs');
      previewRow.classList.add('rec-split-inputs');
      const outOfLine = node('p', {className: 'rec-help'}, '台詞の範囲外に分割位置があります。「割り当て用に分割」で全区間を取り出せます。');
      const assign = button('割り当て用に分割', () => save(collect), 'primary');
      const apply = button('2つの台詞に分ける', () => save(commit));

      function render() {
        undo.disabled = !history.length;
        const segments = ranges();
        drawWave(canvas, peaks, segments, [], buffer.length, positions.map(frameAt));
        points.hidden = !positions.length;
        points.replaceChildren(...positions.map((ms, index) => {
          const time = (ms / 1000).toFixed(3);
          const remove = button(`${time} 秒 ×`, () => {
            preview.stop();
            history.push({index, ms, removed: true});
            positions.splice(index, 1);
            render();
            (points.children[Math.min(index, positions.length - 1)] || seconds).focus();
            report('');
          });
          remove.setAttribute('aria-label', `${time} 秒の分割位置を外す`);
          return remove;
        }));
        const index = Math.max(0, partPicker.selectedIndex);
        partPicker.replaceChildren(...segments.map(([from, to], i) => node('option', {},
          `${partName(i)}　${(from / rate).toFixed(3)} ～ ${(to / rate).toFixed(3)} 秒`)));
        partPicker.selectedIndex = Math.min(index, segments.length - 1);
        previewRow.hidden = !positions.length;
        summary.textContent = positions.length ? `分割後の音声 ${segments.length} 件` : '分割位置がありません。';
        assign.disabled = !positions.length;
        const outside = positions.length > 0 && positions.at(-1) >= playableMs;
        apply.disabled = !positions.length || outside;
        apply.textContent = `${Math.max(2, segments.length)}つの台詞に分ける`;
        outOfLine.hidden = !outside;
      }

      function addPosition(ms) {
        if (!Number.isFinite(ms) || ms < 1 || ms >= endMs) {
          report(`分割位置は 0.001 ～ ${((endMs - 1) / 1000).toFixed(3)} 秒の範囲で指定してください。`, true);
          return;
        }
        if (positions.includes(ms)) {
          report('その分割位置はすでに追加されています。', true);
          return;
        }
        preview.stop();
        positions.push(ms);
        positions.sort((a, b) => a - b);
        history.push({index: positions.indexOf(ms), ms, removed: false});
        seconds.value = (ms / 1000).toFixed(3);
        render();
        report('');
      }
      function addField() { addPosition(Math.round(seconds.valueAsNumber * 1000)); }
      seconds.onkeydown = event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        addField();
      };
      canvas.onclick = event => {
        if (add.disabled) return;
        const frame = clickedFrame(canvas, event, buffer.length);
        if (!event.shiftKey) return addPosition(Math.round(frame * 1000 / rate));
        preview.stop();
        previewRow.hidden = false;
        partPicker.selectedIndex = ranges().findIndex(([, end]) => frame < end);
        listen.click();
      };
      body.append(node('p', {className: 'rec-help'}, '波形をクリックすると分割位置を追加し、Shift＋クリックするとその区間だけをプレビュー再生します。秒数入力でも追加できます。×で削除、Ctrl+Z で元に戻します。'),
        wave, positionRow, points, summary, previewRow, outOfLine);
      footer.prepend(apply, assign);

      async function save(finish) {
        preview.stop();
        const parts = ranges();
        if (parts.some(([from, to]) => 44 + (to - from) * buffer.numberOfChannels * 2 > maxAudioBytes)) {
          report('分割後の音声が1本あたり30MBを超えます。分割位置を追加するか、「音声をカット」で短くしてください。', true);
          return;
        }
        const controls = [seconds, add, undo, ...points.children, partPicker, listen, assign, apply];
        const disabled = controls.map(control => control.disabled);
        controls.forEach(control => { control.disabled = true; });
        report('音声を分割しています…');
        try {
          const stem = audio.name.replace(/\.[^.]+$/, '').slice(0, 245);
          const clips = [];
          for (const [index, [from, to]] of parts.entries()) {
            clips.push(await Studio.loadAudio(waveFile(buffer, `${stem}（${partName(index)}）.wav`, from, to)));
            if (!dialog.open) return;
          }
          finish(clips, positions);
          close();
        } catch (error) {
          if (dialog.open) report(error.message, true);
        } finally {
          controls.forEach((control, index) => { control.disabled = disabled[index]; });
        }
      }

      render();
      report('');
      seconds.focus();
    } catch (error) {
      if (dialog.open) report('波形を読み込めませんでした。' + error.message, true);
    }
  }

  function mount(container, {audio, playableMs, stopPlayback, commit, split, collect}) {
    const record = button('マイクで録音', () => { stopPlayback(); openRecorder(commit); });
    const cut = button('音声をカット', () => { stopPlayback(); openCutter(audio, commit); });
    const divide = button('音声を分割', () => { stopPlayback(); openSplitter(audio, playableMs, split, collect); });
    cut.disabled = divide.disabled = !audio;
    container.append(group(record, cut, divide));
  }

  window.StudioRec = {mount, restore};
})();
