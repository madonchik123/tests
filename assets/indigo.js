/* ==========================================================================
   INDIGO-style testing engine
   Expects window.INDIGO_TEST = { code, title, kind, note, questions: [...] }
   Question types: { type:"mc", text, options[], correct, image? }
                 | { type:"ms", text, options[], correct:[...], image? } (несколько ответов)
                 | { type:"match", text, pairs:[[left,right],...], image? } (соответствие)
                 | { type:"text", text, answer, aliases[], image? }
   ========================================================================== */
(function () {
  'use strict';

  var TEST = window.INDIGO_TEST;
  var app = document.getElementById('app');
  if (!TEST || !app) return;

  var LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'К'];
  var PASS_PERCENT = 50;
  var GRADE_SCALE = [
    { min: 90, mark: 5 },
    { min: 75, mark: 4 },
    { min: 50, mark: 3 },
    { min: 0, mark: 2 }
  ];

  var state = {
    screen: 'start',
    settings: { count: 'all', time: 0, shuffleOptions: true, shuffleQuestions: true },
    items: [],
    index: 0,
    startedAt: 0,
    elapsed: 0,
    timeLeft: 0,
    timerId: null,
    protocolIndex: 0
  };

  /* ------------------------------------------------------------------ utils */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normalize(value) {
    var s = String(value || '')
      .toLowerCase()
      .trim()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ');
    // Preserve exact symbols for code/operator answers (e.g. ==, !=, &&, ||, !, &, \n)
    if (/[=!&|\\<>]/.test(s)) return s.replace(/\s+/g, '');
    return s
      .replace(/[^\wа-я0-9\s.\-%/]/gi, '')
      .replace(/\s+/g, ' ');
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  function fmtTime(seconds) {
    var s = Math.max(0, seconds);
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  function fmtElapsed(ms) {
    var s = Math.round(ms / 1000);
    var m = Math.floor(s / 60);
    var r = s % 60;
    if (m <= 0) return r + ' с';
    return m + ' мин ' + r + ' с';
  }

  function plural(n, one, few, many) {
    var n10 = n % 10;
    var n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
    return many;
  }

  /* --------------------------------------------------------------- answering */

  function answered(item) {
    if (item.q.type === 'ms') return Array.isArray(item.value) && item.value.length > 0;
    if (item.q.type === 'match') {
      return Array.isArray(item.value) && item.value.length === item.q.pairs.length &&
        item.value.every(function (v) { return v !== null && v !== undefined && v !== ''; });
    }
    if (item.value === null || item.value === undefined) return false;
    if (item.q.type === 'text') return String(item.value).trim() !== '';
    return true;
  }

  function correctPositions(item) {
    return item.q.correct
      .map(function (originalIndex) { return item.order.indexOf(originalIndex); })
      .sort(function (a, b) { return a - b; });
  }

  function isCorrect(item) {
    if (!answered(item)) return false;
    if (item.q.type === 'mc') return item.order[item.value] === item.q.correct;
    if (item.q.type === 'ms') {
      var chosen = item.value.slice().sort(function (a, b) { return a - b; });
      var right = correctPositions(item);
      if (chosen.length !== right.length) return false;
      return chosen.every(function (pos, i) { return pos === right[i]; });
    }
    if (item.q.type === 'match') {
      return item.q.pairs.every(function (_, i) {
        return Number(item.value[i]) === i;
      });
    }
    var value = normalize(item.value);
    if (value === normalize(item.q.answer)) return true;
    return (item.q.aliases || []).some(function (alias) {
      return normalize(alias) === value;
    });
  }

  function optionText(item, pos) {
    return item.q.options[item.order[pos]];
  }

  function optionLabel(item, pos) {
    return LETTERS[pos] + '. ' + optionText(item, pos);
  }

  function answerText(item) {
    if (!answered(item)) return '';
    if (item.q.type === 'mc') return optionLabel(item, item.value);
    if (item.q.type === 'ms') {
      return item.value.slice().sort(function (a, b) { return a - b; })
        .map(function (pos) { return optionLabel(item, pos); }).join('; ');
    }
    if (item.q.type === 'match') {
      return item.q.pairs.map(function (pair, i) {
        var r = item.value[i];
        return pair[0] + ' → ' + (r !== null && r !== '' ? item.q.pairs[Number(r)][1] : '—');
      }).join('; ');
    }
    return String(item.value).trim();
  }

  function correctText(item) {
    if (item.q.type === 'mc') {
      var pos = item.order.indexOf(item.q.correct);
      return LETTERS[pos] + '. ' + item.q.options[item.q.correct];
    }
    if (item.q.type === 'ms') {
      return correctPositions(item).map(function (p) { return optionLabel(item, p); }).join('; ');
    }
    if (item.q.type === 'match') {
      return item.q.pairs.map(function (pair) {
        return pair[0] + ' → ' + pair[1];
      }).join('; ');
    }
    return item.q.answer;
  }

  /* ------------------------------------------------------------- statistics */

  function stats() {
    var total = state.items.length;
    var correct = 0;
    var answeredCount = 0;
    state.items.forEach(function (item) {
      if (answered(item)) answeredCount++;
      if (isCorrect(item)) correct++;
    });
    var percent = total ? Math.round((correct / total) * 100) : 0;
    var grade = GRADE_SCALE.filter(function (g) { return percent >= g.min; })[0].mark;
    return {
      total: total,
      correct: correct,
      wrong: answeredCount - correct,
      missed: total - answeredCount,
      percent: percent,
      grade: grade,
      passed: percent >= PASS_PERCENT
    };
  }

  /* ---------------------------------------------------------------- screens */

  function header(title, right) {
    return '<div class="app-header">' +
      '<div class="app-title">' + esc(title) + '</div>' +
      (right || '') +
      '</div>';
  }

  function timerMarkup() {
    if (!state.settings.time) return '';
    return '<span class="app-timer' + (state.timeLeft <= 60 ? ' warn' : '') + '" id="timer">' +
      fmtTime(state.timeLeft) + '</span>';
  }

  function progressPercent() {
    if (!state.items.length) return 0;
    var answeredCount = state.items.filter(answered).length;
    return Math.round((answeredCount / state.items.length) * 100);
  }

  /* ------------------------------------------------------------------ start */

  function renderStart() {
    state.screen = 'start';
    stopTimer();

    var total = TEST.questions.length;
    var countOptions = ['all', '10', '20', '30', '50'].filter(function (value) {
      return value === 'all' || Number(value) < total;
    });
    var countLabels = { all: 'Все вопросы (' + total + ')' };

    var countSelect = countOptions.map(function (value) {
      var label = countLabels[value] || value + ' ' + plural(Number(value), 'вопрос', 'вопроса', 'вопросов');
      return '<option value="' + value + '"' + (String(state.settings.count) === value ? ' selected' : '') + '>' + label + '</option>';
    }).join('');

    var timeOptions = [
      ['0', 'Без ограничения'],
      ['10', '10 минут'],
      ['20', '20 минут'],
      ['30', '30 минут'],
      ['45', '45 минут'],
      ['60', '60 минут'],
      ['90', '90 минут']
    ].map(function (pair) {
      return '<option value="' + pair[0] + '"' + (String(state.settings.time) === pair[0] ? ' selected' : '') + '>' + pair[1] + '</option>';
    }).join('');

    app.innerHTML =
      '<div class="app">' +
        header(TEST.title, '<span class="app-pos">' + esc(TEST.kind) + '</span>') +
        '<div class="app-body">' +
          '<div class="desc-head">Описание теста</div>' +
          '<div class="desc-name">' + esc(TEST.title) + '</div>' +
          '<div class="desc-kind">' + esc(TEST.kind) + '</div>' +
          (TEST.note ? '<div class="desc-note">' + esc(TEST.note) + '</div>' : '') +
          '<table class="desc">' +
            '<tr><td>Дисциплина</td><td>' + esc(TEST.code) + '</td></tr>' +
            '<tr><td>Вопросов в базе</td><td>' + total + '</td></tr>' +
            '<tr><td>Максимальный балл</td><td>' + total + '</td></tr>' +
            '<tr><td>Проходной балл</td><td>' + PASS_PERCENT + '%</td></tr>' +
            '<tr><td>Шкала оценок</td><td>5 — от 90%, 4 — от 75%, 3 — от 50%, 2 — ниже 50%</td></tr>' +
          '</table>' +
          '<div class="settings">' +
            '<label class="field"><span>Количество вопросов</span><select id="cfg-count">' + countSelect + '</select></label>' +
            '<label class="field"><span>Ограничение по времени</span><select id="cfg-time">' + timeOptions + '</select></label>' +
            '<label class="check"><input type="checkbox" id="cfg-shuffle-q"' + (state.settings.shuffleQuestions ? ' checked' : '') + '> Перемешивать вопросы</label>' +
            '<label class="check"><input type="checkbox" id="cfg-shuffle"' + (state.settings.shuffleOptions ? ' checked' : '') + '> Перемешивать варианты ответов</label>' +
          '</div>' +
          '<div class="start-actions">' +
            '<button class="btn btn-primary" id="btn-start">Начать тестирование</button>' +
            '<a class="btn btn-plain" href="index.html">К списку тестов</a>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.getElementById('btn-start').addEventListener('click', function () {
      state.settings.count = document.getElementById('cfg-count').value;
      state.settings.time = Number(document.getElementById('cfg-time').value);
      state.settings.shuffleOptions = document.getElementById('cfg-shuffle').checked;
      state.settings.shuffleQuestions = document.getElementById('cfg-shuffle-q').checked;
      startTest();
    });
  }

  /* ------------------------------------------------------------------- test */

  function startTest() {
    var pool = state.settings.shuffleQuestions ? shuffle(TEST.questions) : TEST.questions.slice();
    if (state.settings.count !== 'all') {
      pool = pool.slice(0, Math.min(Number(state.settings.count), pool.length));
    }

    state.items = pool.map(function (q) {
      var order = null;
      var value = null;
      if (q.type === 'mc' || q.type === 'ms') {
        order = q.options.map(function (_, i) { return i; });
        if (state.settings.shuffleOptions) order = shuffle(order);
        value = q.type === 'ms' ? [] : null;
      } else if (q.type === 'match') {
        order = q.pairs.map(function (_, i) { return i; });
        if (state.settings.shuffleOptions) order = shuffle(order);
        value = q.pairs.map(function () { return ''; });
      }
      return { q: q, order: order, value: value, verified: false };
    });

    state.index = 0;
    state.protocolIndex = 0;
    state.startedAt = Date.now();
    state.elapsed = 0;
    state.timeLeft = state.settings.time * 60;
    state.screen = 'test';

    startTimer();
    renderTest();
  }

  function startTimer() {
    stopTimer();
    if (!state.settings.time) return;
    state.timerId = setInterval(function () {
      state.timeLeft--;
      var el = document.getElementById('timer');
      if (el) {
        el.textContent = fmtTime(state.timeLeft);
        if (state.timeLeft <= 60) el.classList.add('warn');
      }
      if (state.timeLeft <= 0) finish('time');
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function collect() {
    var item = state.items[state.index];
    if (!item) return;
    if (item.q.type === 'mc') {
      var checked = document.querySelector('input[name="opt"]:checked');
      item.value = checked ? Number(checked.value) : null;
    } else if (item.q.type === 'ms') {
      item.value = Array.prototype.map.call(
        app.querySelectorAll('.opt input:checked'),
        function (el) { return Number(el.value); }
      ).sort(function (a, b) { return a - b; });
    } else if (item.q.type === 'match') {
      item.value = Array.prototype.map.call(
        app.querySelectorAll('.match-select'),
        function (el) { return el.value; }
      );
    } else {
      var input = document.getElementById('text-answer');
      if (input) item.value = input.value;
    }
  }

  function renderTest() {
    state.screen = 'test';
    var item = state.items[state.index];
    var last = state.index === state.items.length - 1;

    app.innerHTML =
      '<div class="app">' +
        header(
          TEST.title,
          '<span class="app-pos">Вопрос ' + (state.index + 1) + ' из ' + state.items.length + '</span>' +
          timerMarkup() +
          '<button class="app-close" id="btn-close" title="Прервать тестирование" aria-label="Прервать тестирование">×</button>'
        ) +
        '<div class="app-body">' + questionMarkup(item, state.index) + '</div>' +
        '<div class="app-footer">' +
          '<button class="btn" id="btn-prev"' + (state.index === 0 ? ' disabled' : '') + '>← Назад</button>' +
          '<button class="btn" id="btn-verify"' + (item.verified ? ' disabled' : '') + '>Проверить</button>' +
          '<div class="footer-spacer"></div>' +
          '<span class="progress-label" id="progress-label">Отвечено ' + answeredCount() + ' из ' + state.items.length + '</span>' +
          '<div class="progress" title="Отвечено вопросов"><i id="progress" style="width:' + progressPercent() + '%"></i></div>' +
          '<button class="btn btn-primary" id="btn-next">' + (last ? 'Завершить' : 'Далее →') + '</button>' +
        '</div>' +
      '</div>';

    bindTest();
  }

  function questionMarkup(item, index, options) {
    var opts = options || {};
    var q = item.q;
    var html = '<div class="q-head">' +
      '<span class="q-num">Вопрос ' + (index + 1) + '</span>' +
      '<span class="q-points">1 балл</span>' +
      '</div>' +
      '<div class="q-text">' + esc(q.text) + '</div>';

    if (q.image) {
      html += '<div class="q-media"><img src="' + esc(q.image) + '" alt="Иллюстрация к вопросу" loading="lazy"></div>';
    }

    if (q.type === 'mc' || q.type === 'ms') {
      var multi = q.type === 'ms';
      var chosen = multi ? (item.value || []) : [];
      html += '<div class="options" role="' + (multi ? 'group' : 'radiogroup') + '">';
      item.order.forEach(function (originalIndex, pos) {
        var classes = ['opt'];
        if (multi) classes.push('multi');
        var selected = multi ? chosen.indexOf(pos) >= 0 : item.value === pos;
        var rightOption = multi ? q.correct.indexOf(originalIndex) >= 0 : originalIndex === q.correct;
        if (selected) classes.push('selected');
        if (item.verified) {
          classes.push('locked');
          if (rightOption) classes.push('correct');
          else if (selected) classes.push('wrong');
        }
        html += '<label class="' + classes.join(' ') + '" data-pos="' + pos + '">' +
          '<input type="' + (multi ? 'checkbox' : 'radio') + '" name="opt" value="' + pos + '"' +
            (selected ? ' checked' : '') +
            (item.verified ? ' disabled' : '') + '>' +
          '<span class="mark" aria-hidden="true"></span>' +
          '<span class="letter">' + LETTERS[pos] + '.</span>' +
          '<span class="label">' + esc(q.options[originalIndex]) + '</span>' +
          '</label>';
      });
      html += '</div>';
      if (multi && !opts.hideHint) {
        html += '<div class="q-hint">Можно выбрать несколько вариантов ответа.</div>';
      }
    } else if (q.type === 'match') {
      html += '<div class="match-list">';
      q.pairs.forEach(function (pair, i) {
        var val = item.value && item.value[i] !== undefined ? String(item.value[i]) : '';
        var rowCls = 'match-row';
        if (item.verified) {
          rowCls += (val !== '' && Number(val) === i) ? ' correct' : ' wrong';
        }
        var selectHtml = '<select class="match-select" data-i="' + i + '"' + (item.verified ? ' disabled' : '') + '>' +
          '<option value="">— выберите соответствие —</option>' +
          item.order.map(function (origIdx) {
            return '<option value="' + origIdx + '"' + (val === String(origIdx) ? ' selected' : '') + '>' +
              esc(q.pairs[origIdx][1]) + '</option>';
          }).join('') +
          '</select>';
        html += '<div class="' + rowCls + '">' +
          '<div class="match-left"><span class="match-num">' + (i + 1) + '.</span> ' + esc(pair[0]) + '</div>' +
          '<div class="match-right">' + selectHtml + '</div>' +
          '</div>';
      });
      html += '</div>';
      if (!opts.hideHint) {
        html += '<div class="q-hint">Установите соответствие для каждой строки.</div>';
      }
    } else {
      html += '<input class="text-answer" type="text" id="text-answer" value="' + esc(item.value || '') + '"' +
        ' placeholder="Введите ответ"' + (item.verified ? ' disabled' : '') +
        ' autocomplete="off" autocapitalize="off" spellcheck="false">' +
        (opts.hideHint ? '' : '<div class="q-hint">Регистр, «ё» и лишние пробелы не учитываются.</div>');
    }

    if (item.verified) html += commentMarkup(item);
    return html;
  }

  function commentMarkup(item) {
    var ok = isCorrect(item);
    var html = '<div class="answer-comment">';

    if (!answered(item)) {
      html += '<div class="line"><span class="k">Ваш ответ:</span> <span class="missed-text">нет ответа</span></div>';
    } else {
      html += '<div class="line"><span class="k">Ваш ответ:</span> <span class="' +
        (ok ? 'correct-text' : 'wrong-text') + '">' + esc(answerText(item)) + '</span></div>';
    }

    if (!ok) {
      html += '<div class="line"><span class="k">Правильный ответ:</span> <span class="correct-text">' +
        esc(correctText(item)) + '</span></div>';
    }

    html += '<div class="line"><span class="k">Балл:</span> ' + (ok ? '1 из 1' : '0 из 1') + '</div>';
    html += '</div>';
    return html;
  }

  function bindTest() {
    var prev = document.getElementById('btn-prev');
    var next = document.getElementById('btn-next');
    var verify = document.getElementById('btn-verify');
    var close = document.getElementById('btn-close');

    if (prev) prev.addEventListener('click', function () { collect(); goTo(state.index - 1); });
    if (next) next.addEventListener('click', onNext);
    if (verify) verify.addEventListener('click', verifyCurrent);
    if (close) close.addEventListener('click', confirmAbort);

    app.querySelectorAll('.opt input').forEach(function (input) {
      input.addEventListener('change', function () {
        var item = state.items[state.index];
        if (item.q.type === 'ms') {
          item.value = Array.prototype.map.call(
            app.querySelectorAll('.opt input:checked'),
            function (el) { return Number(el.value); }
          ).sort(function (a, b) { return a - b; });
          app.querySelectorAll('.opt').forEach(function (opt) {
            var pos = Number(opt.getAttribute('data-pos'));
            opt.classList.toggle('selected', item.value.indexOf(pos) >= 0);
          });
        } else {
          item.value = Number(input.value);
          app.querySelectorAll('.opt').forEach(function (opt) {
            opt.classList.toggle('selected', opt.getAttribute('data-pos') === input.value);
          });
        }
        updateProgress();
      });
    });

    app.querySelectorAll('.match-select').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var item = state.items[state.index];
        var idx = Number(sel.getAttribute('data-i'));
        item.value[idx] = sel.value;
        updateProgress();
      });
    });

    var text = document.getElementById('text-answer');
    if (text) {
      text.focus({ preventScroll: true });
      text.addEventListener('input', function () {
        state.items[state.index].value = text.value;
        updateProgress();
      });
      text.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          onNext();
        }
      });
    }
  }

  function updateProgress() {
    var bar = document.getElementById('progress');
    if (bar) bar.style.width = progressPercent() + '%';
    var label = document.getElementById('progress-label');
    if (label) label.textContent = 'Отвечено ' + answeredCount() + ' из ' + state.items.length;
  }

  function answeredCount() {
    return state.items.filter(answered).length;
  }

  function goTo(index) {
    if (index < 0 || index >= state.items.length) return;
    state.index = index;
    renderTest();
  }

  function verifyCurrent() {
    collect();
    var item = state.items[state.index];
    if (!answered(item)) {
      flashFooter('Сначала выберите или введите ответ');
      return;
    }
    item.verified = true;
    renderTest();
  }

  function onNext() {
    collect();
    if (state.index === state.items.length - 1) {
      var st = stats();
      var unanswered = state.items.length - st.correct - st.wrong;
      if (unanswered > 0 && !confirm('Без ответа осталось вопросов: ' + unanswered + '. Завершить тестирование?')) {
        return;
      }
      finish('manual');
      return;
    }
    goTo(state.index + 1);
  }

  function confirmAbort() {
    if (confirm('Прервать тестирование? Результат не будет сохранён.')) {
      stopTimer();
      renderStart();
    }
  }

  function flashFooter(message) {
    var footer = document.querySelector('.app-footer');
    if (!footer) return;
    var note = document.createElement('div');
    note.className = 'footer-note';
    note.style.margin = '0';
    note.style.color = '#c62828';
    note.textContent = message;
    footer.appendChild(note);
    setTimeout(function () { note.remove(); }, 2200);
  }

  /* ----------------------------------------------------------------- finish */

  function finish(reason) {
    collect();
    stopTimer();
    state.items.forEach(function (item) { item.verified = true; });
    state.elapsed = Date.now() - state.startedAt;
    state.screen = 'result';
    state.finishReason = reason;
    renderResult();
  }

  function renderResult() {
    var st = stats();
    var kindLabel = st.passed ? 'Тест пройден' : 'Тест не пройден';
    var finishedAt = new Date();
    var dateLabel = finishedAt.toLocaleDateString('ru-RU') + ', ' +
      finishedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

    app.innerHTML =
      '<div class="app">' +
        header('Результат тестирования', '<button class="app-close" id="btn-home" title="К списку тестов" aria-label="К списку тестов">×</button>') +
        '<div class="app-body">' +
          '<div class="result-head">' +
            '<div class="result-grade' + (st.passed ? '' : ' bad') + '">' + st.grade + '</div>' +
            '<div class="result-status ' + (st.passed ? 'passed' : 'failed') + '">' + kindLabel + '</div>' +
            '<div class="result-sub">' + esc(TEST.title) + '</div>' +
          '</div>' +
          (state.finishReason === 'time'
            ? '<div class="result-note">Время тестирования истекло — ответы сохранены автоматически.</div>'
            : '') +
          '<table class="result">' +
            '<tr><th>Тест</th><td>' + esc(TEST.title) + '</td></tr>' +
            '<tr><th>Тип аттестации</th><td>' + esc(TEST.kind) + '</td></tr>' +
            '<tr><th>Всего вопросов</th><td>' + st.total + '</td></tr>' +
            '<tr><th>Правильных ответов</th><td>' + st.correct + '</td></tr>' +
            '<tr><th>Неправильных ответов</th><td>' + st.wrong + '</td></tr>' +
            '<tr><th>Без ответа</th><td>' + st.missed + '</td></tr>' +
            '<tr><th>Баллы</th><td>' + st.correct + ' из ' + st.total + '</td></tr>' +
            '<tr><th>Процент выполнения</th><td>' + st.percent + '%</td></tr>' +
            '<tr><th>Оценка</th><td>' + st.grade + ' (' + st.percent + '%)</td></tr>' +
            '<tr><th>Затраченное время</th><td>' + fmtElapsed(state.elapsed) + '</td></tr>' +
            '<tr><th>Дата и время</th><td>' + dateLabel + '</td></tr>' +
            '<tr><th>Результат</th><td>' + kindLabel + '</td></tr>' +
          '</table>' +
          '<div class="result-actions">' +
            '<button class="btn btn-primary" id="btn-protocol">Показать протокол</button>' +
            '<button class="btn" id="btn-retry">Пройти заново</button>' +
            '<button class="btn" id="btn-print-result">Печать</button>' +
            '<a class="btn" href="index.html">К списку тестов</a>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.getElementById('btn-home').addEventListener('click', function () {
      window.location.href = 'index.html';
    });
    document.getElementById('btn-protocol').addEventListener('click', function () {
      state.protocolIndex = 0;
      renderProtocol();
    });
    document.getElementById('btn-retry').addEventListener('click', renderStart);
    document.getElementById('btn-print-result').addEventListener('click', function () { window.print(); });
  }

  /* --------------------------------------------------------------- protocol */

  function renderProtocol() {
    state.screen = 'protocol';
    var item = state.items[state.protocolIndex];
    var ok = isCorrect(item);

    var list = state.items.map(function (it, i) {
      var cls = !answered(it) ? 'missed' : (isCorrect(it) ? 'ok' : 'bad');
      if (i === state.protocolIndex) cls += ' active';
      return '<button class="' + cls + '" data-i="' + i + '" title="Вопрос ' + (i + 1) + '">' + (i + 1) + '</button>';
    }).join('');

    app.innerHTML =
      '<div class="app">' +
        header('Протокол тестирования', '<span class="app-pos">Вопрос ' + (state.protocolIndex + 1) + ' из ' + state.items.length + '</span>' +
          '<button class="app-close" id="btn-home" title="К списку тестов" aria-label="К списку тестов">×</button>') +
        '<div class="app-body">' +
          '<div class="protocol">' +
            '<div class="protocol-list" id="protocol-list">' + list + '</div>' +
            '<div class="protocol-body">' +
              questionMarkup(item, state.protocolIndex, { hideHint: true }) +
              '<div class="answer-comment"><div class="line"><span class="k">Итог по вопросу:</span> ' +
                (ok ? '<span class="correct-text">верно, 1 балл</span>' :
                  (answered(item) ? '<span class="wrong-text">неверно, 0 баллов</span>' : '<span class="missed-text">нет ответа, 0 баллов</span>')) +
              '</div></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="app-footer">' +
          '<button class="btn" id="btn-back-result">← К результату</button>' +
          '<button class="btn" id="btn-print">Печать</button>' +
          '<div class="footer-spacer"></div>' +
          '<button class="btn" id="btn-prev-q"' + (state.protocolIndex === 0 ? ' disabled' : '') + '>←</button>' +
          '<button class="btn" id="btn-next-q"' + (state.protocolIndex === state.items.length - 1 ? ' disabled' : '') + '>→</button>' +
        '</div>' +
      '</div>';

    document.getElementById('btn-home').addEventListener('click', function () {
      window.location.href = 'index.html';
    });
    document.getElementById('btn-back-result').addEventListener('click', renderResult);
    document.getElementById('btn-print').addEventListener('click', function () { window.print(); });
    document.getElementById('btn-prev-q').addEventListener('click', function () {
      if (state.protocolIndex > 0) { state.protocolIndex--; renderProtocol(); }
    });
    document.getElementById('btn-next-q').addEventListener('click', function () {
      if (state.protocolIndex < state.items.length - 1) { state.protocolIndex++; renderProtocol(); }
    });

    document.getElementById('protocol-list').addEventListener('click', function (event) {
      var button = event.target.closest('button[data-i]');
      if (!button) return;
      state.protocolIndex = Number(button.getAttribute('data-i'));
      renderProtocol();
    });
  }

  /* --------------------------------------------------------------- keyboard */

  document.addEventListener('keydown', function (event) {
    if (event.target && /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName)) return;

    if (state.screen === 'test') {
      if (event.key === 'ArrowLeft') {
        collect();
        goTo(state.index - 1);
      } else if (event.key === 'ArrowRight') {
        onNext();
      } else if (/^[1-9]$/.test(event.key)) {
        var pos = Number(event.key) - 1;
        var item = state.items[state.index];
        if (item && (item.q.type === 'mc' || item.q.type === 'ms') && pos < item.order.length && !item.verified) {
          if (item.q.type === 'ms') {
            var current = item.value || [];
            item.value = current.indexOf(pos) >= 0
              ? current.filter(function (p) { return p !== pos; })
              : current.concat(pos).sort(function (a, b) { return a - b; });
          } else {
            item.value = pos;
          }
          renderTest();
        }
      }
    } else if (state.screen === 'protocol') {
      if (event.key === 'ArrowLeft' && state.protocolIndex > 0) {
        state.protocolIndex--;
        renderProtocol();
      } else if (event.key === 'ArrowRight' && state.protocolIndex < state.items.length - 1) {
        state.protocolIndex++;
        renderProtocol();
      }
    }
  });

  /* ------------------------------------------------------------------- boot */

  renderStart();
})();
