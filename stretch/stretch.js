/* Optional audio-based timeline fitting. Saved timings use the app's regular project fields. */
(() => {
  'use strict';

  const maxMs = 60000;
  const minProjectMs = 1000;
  const toMs = time => Math.round(time * 1000);
  const seconds = ms => (ms / 1000).toFixed(3);
  const readStart = line => toMs(line.start);

  function restoreLine(value, start, end, duration) {
    if (!value || value.start !== start || value.end !== end || !Number.isFinite(value.previousEnd)) return;
    const previousEnd = toMs(value.previousEnd) / 1000;
    if (previousEnd > start && previousEnd <= duration) return {start, end, previousEnd};
  }

  function originalEnd(line) {
    return restoreLine(line.stretchTiming, line.start, line.end, Infinity)?.previousEnd ?? line.end;
  }

  function rememberLine(line, end) {
    const previousEnd = line.audio ? originalEnd(line) : line.end;
    if (previousEnd !== end) return {start: line.start, end, previousEnd};
  }

  async function audioLength(audio) {
    try {
      const {buffer} = await window.Studio.readAudio(audio);
      return Math.max(1, Math.ceil(buffer.duration * 1000 - 1e-8));
    } catch {
      throw Error(`「${audio.name}」を読み込めませんでした。録音を入れ直してください。`);
    }
  }

  function voiceLength(line, audioMs) {
    return (line.audioDelayMs || 0) + audioMs + (line.audioTailMs || 0);
  }

  function projectDuration(ms) {
    if (ms > maxMs) throw Error(`調整後の動画が60秒を超えます（${seconds(ms)}秒）。音声か余白を短くしてください。`);
    return Math.max(minProjectMs, ms);
  }

  function fitLine(project, line, audioMs, before, after) {
    const end = readStart(line) + before + audioMs + after;
    const duration = projectDuration(Math.max(toMs(project.duration), end));
    const updated = {...line, end: end / 1000};
    if (before) updated.audioDelayMs = before;
    else delete updated.audioDelayMs;
    if (after) updated.audioTailMs = after;
    else delete updated.audioTailMs;
    updated.stretchTiming = rememberLine(line, updated.end);
    return {duration: duration / 1000, lines: project.lines.map(item => item === line ? updated : item)};
  }

  function mapTime(anchors, time) {
    const nextIndex = anchors.findIndex(point => time < point.from);
    const previous = anchors[nextIndex === -1 ? anchors.length - 1 : nextIndex - 1];
    if (nextIndex === -1) return previous.to + time - previous.from;
    const next = anchors[nextIndex];
    return previous.to + (time - previous.from) * (next.to - previous.to) / (next.from - previous.from);
  }

  function dialogueAnchors(voices) {
    // Keep the start offsets of concurrent recordings and the gaps between groups.
    const groups = [];
    for (const voice of [...voices].sort((a, b) => a.start - b.start)) {
      const group = groups.at(-1);
      if (!group || voice.start >= group.end) {
        groups.push({lastStart: voice.start, end: voice.end, fittedEnd: voice.start + voice.length});
      } else {
        group.lastStart = voice.start;
        group.end = Math.max(group.end, voice.end);
        group.fittedEnd = Math.max(group.fittedEnd, voice.start + voice.length);
      }
    }
    const anchors = [{from: 0, to: 0}];
    let shift = 0;
    for (const group of groups) {
      if (group.fittedEnd === group.end) continue;
      if (group.lastStart > anchors.at(-1).from) anchors.push({from: group.lastStart, to: group.lastStart + shift});
      anchors.push({from: group.end, to: group.fittedEnd + shift});
      shift += group.fittedEnd - group.end;
    }
    return anchors;
  }

  function sequentialAnchors(voices) {
    // Simultaneous lines share one visual interval but get separate playback slots.
    const groups = [];
    for (const voice of [...voices].sort((a, b) => a.start - b.start)) {
      if (groups.at(-1)?.start !== voice.start) {
        groups.push({start: voice.start, end: voice.end, items: []});
      }
      const group = groups.at(-1);
      group.end = Math.max(group.end, voice.end);
      group.items.push(voice);
    }
    const anchors = [{from: 0, to: 0}];
    for (const [index, group] of groups.entries()) {
      const last = anchors.at(-1);
      let cursor = last.to + group.start - last.from;
      if (group.start > last.from) anchors.push({from: group.start, to: cursor});
      for (const voice of group.items) {
        voice.slot = cursor;
        cursor += voice.length;
      }
      const end = Math.min(group.end, groups[index + 1]?.start ?? Infinity);
      anchors.push({from: end, to: cursor});
    }
    return anchors;
  }

  function fitKeys(project, anchors, map, duration) {
    const original = project.keys;
    const keys = [...original];
    // An interpolation crossing a change in timing needs a key at that boundary.
    for (const {from} of anchors.slice(1)) {
      const next = original.findIndex(key => toMs(key.t) >= from);
      if (next > 0 && toMs(original[next].t) > from && ['linear','camera'].includes(original[next - 1].tween)) {
        keys.push({...window.Studio.frame(project, from / 1000), t: from / 1000});
      }
    }
    const mapped = keys.map(key => ({...key, t: map(toMs(key.t)) / 1000})).sort((a, b) => a.t - b.t);
    const remaining = mapped.filter(key => toMs(key.t) <= duration);
    if (remaining.some((key, index) => index > 0 && key.t === remaining[index - 1].t)) {
      throw Error('調整すると複数のキーが同じ時刻になります。キーの間隔を広げてから再試行してください。');
    }
    const last = remaining.at(-1);
    if (remaining.length < mapped.length && ['linear','camera'].includes(last?.tween) && toMs(last.t) < duration) {
      remaining.push({...window.Studio.frame({keys: mapped}, duration / 1000), t: duration / 1000});
    }
    if (remaining.length > 400) throw Error('調整後のキーが400件を超えます。キーを減らしてから再試行してください。');
    return remaining;
  }

  function fitProject(project, audioLengths, mode, tail) {
    const voices = project.lines.flatMap(line => line.audio ? [{
      line, start: readStart(line), end: toMs(Math.min(project.duration, originalEnd(line))),
      length: voiceLength(line, audioLengths.get(line.audio.data)),
    }] : []);
    const voiceByLine = new Map(voices.map(voice => [voice.line, voice]));
    const reference = mode === 'reference' ? voices[0] : null;
    const referenceDuration = reference ? projectDuration(reference.length + tail) : 0;
    const globalFit = mode === 'global';
    const anchors = globalFit ? sequentialAnchors(voices)
      : mode === 'linked' ? dialogueAnchors(voices) : [{from: 0, to: 0}];
    const map = time => reference
      ? Math.round(time * referenceDuration / toMs(project.duration))
      : Math.round(mapTime(anchors, time));
    const moved = project.lines.map(line => {
      const voice = voiceByLine.get(line);
      const start = reference?.line === line ? 0 : voice?.slot ?? map(readStart(line));
      const end = voice ? start + voice.length : map(toMs(line.end));
      const next = {...line};
      delete next.stretchTiming;
      return {line: next, start, end};
    });
    const audioEnd = Math.max(...moved.filter(item => item.line.audio).map(item => item.end));
    const duration = projectDuration(globalFit
      ? Math.max(audioEnd + tail, ...moved.map(item => item.end), ...project.keys.map(key => map(toMs(key.t))))
      : audioEnd + tail);
    const remaining = moved.filter(item => item.start < duration);
    if (remaining.some(item => item.end <= item.start)) {
      throw Error('調整すると一部の台詞が1ミリ秒未満になります。より長い音声を使って再試行してください。');
    }
    const keys = fitKeys(project, anchors, map, duration);
    if (reference?.line.cameraAtStart && reference.start > 0) {
      const key = project.keys.find(key => toMs(key.t) === reference.start);
      // The reference line moves to zero while the scene cuts keep their scaled times.
      if (key) keys[0].camera = {...key.camera};
    }
    return {
      changes: {
        duration: duration / 1000,
        keys,
        lines: remaining.map(({line, start, end}) => ({...line, start: start / 1000, end: Math.min(end, duration) / 1000})),
      },
      cutKeys: project.keys.filter(key => map(toMs(key.t)) > duration).length,
      cutLines: moved.filter(item => item.start >= duration).length,
      shortenedLines: remaining.filter(item => item.end > duration).length,
    };
  }

  const node = (tag, attrs = {}, text) => {
    const element = Object.assign(document.createElement(tag), attrs);
    if (text !== undefined) element.textContent = text;
    return element;
  };

  function milliseconds(label, value = 0) {
    const input = node('input', {type: 'number', required: true, min: 0, max: maxMs, step: 1, value});
    const field = node('label', {className: 'field'}, label);
    field.append(input);
    return {field, input};
  }

  function section(container, title) {
    const panel = node('section', {className: 'stretch section-border'});
    panel.append(node('h3', {}, title));
    container.append(panel);
    return panel;
  }

  function report(output, message, error = false) {
    output.textContent = message;
    output.classList.toggle('warning', error);
  }

  function mountLine(container, project, line, host) {
    if (!line.audio) return;
    const panel = section(container, '音声に尺を合わせる');
    const before = milliseconds('音声の前の余白（ms）', line.audioDelayMs);
    const after = milliseconds('音声の後の余白（ms）', line.audioTailMs);
    const inputs = node('div', {className: 'mini-grid'});
    inputs.append(before.field, after.field);
    const output = node('p', {role: 'status'});
    const apply = node('button', {type: 'button'}, 'この台詞を音声に合わせる');
    apply.onclick = async () => {
      if (!host.available() || !before.input.reportValidity() || !after.input.reportValidity()) return;
      const audio = line.audio;
      const beforeMs = before.input.valueAsNumber;
      const afterMs = after.input.valueAsNumber;
      apply.disabled = before.input.disabled = after.input.disabled = true;
      report(output, '音声の長さを読み込んでいます…');
      try {
        const audioMs = await audioLength(audio);
        if (!panel.isConnected || !host.available() || line.audio !== audio) return;
        const changes = fitLine(project, line, audioMs, beforeMs, afterMs);
        host.commit(changes, `台詞の尺を${seconds(beforeMs + audioMs + afterMs)}秒に合わせました。`);
      } catch (error) {
        report(output, error.message, true);
      } finally {
        if (host.available()) apply.disabled = before.input.disabled = after.input.disabled = false;
      }
    };
    panel.append(inputs, node('p', {}, '前後の余白を含めて台詞の尺を調整します。必要に応じて動画の末尾も延長します。'), apply, output);
  }

  function mountProject(container, project, host) {
    const panel = section(container, '一括で音声に尺を合わせる');
    const audio = project.lines.filter(line => line.audio).map(line => line.audio);
    if (!audio.length) {
      panel.append(node('p', {}, '「台詞・音声」で録音を追加すると一括調整できます。'));
      return;
    }
    const tail = milliseconds('動画末尾の余白（ms）');
    const mode = node('select');
    mode.append(node('option', {value: 'fixed'}, '録音の開始位置を保って動画の尺を調整'),
      node('option', {value: 'linked'}, '字幕・音声・カットを連動して調整'));
    if (audio.length === 1) mode.append(node('option', {value: 'reference'}, '1本の録音を基準に全体を伸縮'));
    const modeField = node('label', {className: 'field'}, '合わせ方');
    modeField.append(mode);
    const output = node('p', {role: 'status'});
    const preview = node('button', {type: 'button'}, '変更を確認');
    const apply = node('button', {type: 'button', className: 'primary', hidden: true}, '尺合わせを適用');
    const help = node('p');
    const descriptions = {
      fixed: '録音の開始位置を保ち、最後の音声に動画の尺を合わせます。',
      linked: '録音の尺の差に合わせて、後続の字幕・音声・画角キーも移動します。重なった録音は開始位置の間隔を保ちます。',
      reference: '録音を先頭に置き、字幕とカットの時刻を音声と末尾の余白を合わせた尺に比例調整します。',
    };
    function resetPreview() {
      apply.hidden = true;
      apply.onclick = null;
      report(output, '');
      help.textContent = descriptions[mode.value];
    }
    mode.onchange = tail.input.oninput = resetPreview;
    resetPreview();
    const globalButton = node('button', {type: 'button', className: 'primary'}, 'グローバルストレッチ');
    globalButton.onclick = () => adjust('global');
    preview.onclick = () => adjust(mode.value);
    async function adjust(selectedMode) {
      if (!host.available() || !tail.input.reportValidity()) return;
      resetPreview();
      const tailMs = tail.input.valueAsNumber;
      globalButton.disabled = preview.disabled = mode.disabled = tail.input.disabled = true;
      report(output, '音声の長さを読み込んでいます…');
      try {
        const lengths = new Map();
        for (const recording of audio) {
          if (!lengths.has(recording.data)) lengths.set(recording.data, await audioLength(recording));
          if (!panel.isConnected || !host.available()) return;
        }
        const plan = fitProject(project, lengths, selectedMode, tailMs);
        if (selectedMode === 'global') {
          host.commit(plan.changes, `音声${audio.length}件を順番に並べ、字幕・キー・画角を調整しました（${seconds(toMs(plan.changes.duration))}秒）。`);
          return;
        }
        const notices = [];
        if (plan.cutKeys) notices.push(`範囲外のキー${plan.cutKeys}件を外します`);
        if (plan.cutLines) notices.push(`範囲外の台詞${plan.cutLines}件を外します`);
        if (plan.shortenedLines) notices.push(`末尾にかかる台詞${plan.shortenedLines}件を短縮します`);
        const summary = `動画の尺 ${seconds(toMs(project.duration))}秒 → ${seconds(toMs(plan.changes.duration))}秒。`;
        report(output, summary + (notices.length ? notices.join('。') + '。' : ''), notices.length > 0);
        apply.hidden = false;
        apply.onclick = () => {
          try {
            host.commit(plan.changes, `動画の尺を${seconds(toMs(plan.changes.duration))}秒に合わせました。`);
          } catch (error) {
            report(output, error.message, true);
          }
        };
      } catch (error) {
        report(output, error.message, true);
      } finally {
        globalButton.disabled = preview.disabled = mode.disabled = tail.input.disabled = false;
      }
    };
    const actions = node('div', {className: 'row'});
    actions.append(preview, apply);
    panel.append(tail.field, globalButton,
      node('p', {}, '全音声を開始時刻順（同時は一覧順）に重ならず再生し、字幕・キー・画角を一括で移動します。押すとすぐに適用されます。'),
      output, modeField, help, actions);
  }

  window.StudioStretch = {mountLine, mountProject, rememberLine, restoreLine};
})();
