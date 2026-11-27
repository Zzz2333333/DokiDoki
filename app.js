(function () {
  const app = document.getElementById("app");
  const questionBank = window.QUESTION_BANK;
  const databricksBank = window.DATABRICKS_BANK;
  const examSize = { single: 50, multiple: 20, true_false: 30 };
  const typeLabels = { single: "单选题", multiple: "多选题", true_false: "判断题" };
  const optionLabels = ["A", "B", "C", "D", "E"];
  let state = { view: "welcome", exam: null, answers: {}, feedback: {}, startedAt: null, timer: null };

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function shuffle(items) {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const target = Math.floor(Math.random() * (index + 1));
      [copy[index], copy[target]] = [copy[target], copy[index]];
    }
    return copy;
  }

  function randomizeOptions(question) {
    if (question.type === "true_false") return { ...question };
    const keyMap = new Map();
    const options = shuffle(question.options).map((option, index) => {
      const key = optionLabels[index];
      keyMap.set(option.key, key);
      return { ...option, key };
    });
    const sourceAnswer = question.type === "multiple" ? question.answer.split("") : [question.answer];
    const answer = sourceAnswer.map((key) => keyMap.get(key)).sort().join("");
    return { ...question, options, answer };
  }

  function formatTime(totalSeconds) {
    const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
    const seconds = String(totalSeconds % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  }

  function elapsedSeconds() {
    return state.startedAt ? Math.floor((Date.now() - state.startedAt) / 1000) : 0;
  }

  function topbar(bankName) {
    return `<header class="topbar"><div class="topbar-inner">
      <div class="brand"><span class="brand-mark">工</span><span>工会知识训练</span></div>
      <div class="topbar-actions">${bankName ? `<span class="timer" id="timer">${formatTime(elapsedSeconds())}</span><button class="text-button" data-action="quit">结束本次</button>` : ""}</div>
    </div></header>`;
  }

  function getCounts(bank) {
    const groups = bank.questions;
    return `${groups.single.length} 道单选，${groups.multiple.length} 道多选，${groups.true_false?.length || 0} 道判断`;
  }

  function renderWelcome() {
    clearInterval(state.timer);
    state.timer = null;
    app.innerHTML = `<section class="welcome-screen">
      <div class="welcome-shade" aria-hidden="true"></div>
      <div class="welcome-content">
        <p class="welcome-kicker">工会知识题库</p>
        <h1 class="welcome-title">Doki</h1>
        <button class="welcome-button" data-action="enter">
          <span>Doki的答题训练小助手</span><span class="welcome-arrow" aria-hidden="true">&#8594;</span>
        </button>
      </div>
    </section>`;
  }

  function renderHome() {
    clearInterval(state.timer);
    state.timer = null;
    app.innerHTML = `<div class="app-shell">${topbar("")}
      <section class="home-inner">
        <p class="eyebrow">随机组卷训练</p>
        <h1 class="home-title">选择题库，开始一次 100 题专项训练</h1>
        <p class="home-copy">基层题库按单选、多选和判断组卷。Databricks 从 280 道认证练习题中随机抽取 100 题，作答后显示题目和答案的中英对照。</p>
        <div class="bank-grid">
          ${[
            { id: "base", title: "基层问题练习", kicker: "工会知识题库", data: questionBank.banks.base, detail: getCounts(questionBank.banks.base), metrics: ["50 单选", "20 多选", "30 判断"] },
            { id: "databricks", title: "Databricks 练习", kicker: "Certified Data Engineer Associate", data: databricksBank, detail: "280 道中英对照题", metrics: ["随机抽取 100 题", "答题后查看中文"] },
          ].map(({ id, title, kicker, detail, metrics, data }) => {
            return `<article class="bank-card" data-bank="${id}">
              <p class="bank-kicker">${kicker}</p>
              <h2 class="bank-name">${title}</h2>
              <p class="bank-detail">${detail}</p>
              <div class="bank-metrics">${metrics.map((metric) => `<span>${metric}</span>`).join("")}</div>
              <button class="primary-button" data-action="start" data-bank="${id}">开始练习</button>
            </article>`;
          }).join("")}
        </div>
      </section>
    </div>`;
  }

  function startExam(bank) {
    const bankData = bank === "databricks" ? databricksBank : questionBank.banks.base;
    const groups = {};
    if (bank === "databricks") {
      for (const question of shuffle(Object.values(bankData.questions).flat()).slice(0, 100)) {
        (groups[question.type] ||= []).push(randomizeOptions(question));
      }
    } else {
      Object.keys(examSize).forEach((type) => {
        groups[type] = shuffle(bankData.questions[type]).slice(0, examSize[type]).map(randomizeOptions);
      });
    }
    state = { view: "quiz", exam: { bank, name: bankData.name, groups }, answers: {}, feedback: {}, startedAt: Date.now(), timer: null };
    renderQuiz();
  }

  function getAllQuestions() {
    return Object.values(state.exam.groups).flat();
  }

  function answeredCount() {
    return getAllQuestions().filter((question) => {
      const answer = state.answers[question.id];
      return Array.isArray(answer) ? answer.length > 0 : Boolean(answer);
    }).length;
  }

  function hasAnswer(answer) {
    return Array.isArray(answer) ? answer.length > 0 : Boolean(answer);
  }

  function currentScore() {
    return Object.values(state.feedback).filter((item) => item?.correct).length;
  }

  function answerStateClass(question) {
    const feedback = state.feedback[question.id];
    return feedback ? (feedback.correct ? " is-correct" : " is-wrong") : "";
  }

  function questionCard(question, index) {
    const saved = state.answers[question.id];
    const cardClass = `${saved && (!Array.isArray(saved) || saved.length) ? " is-answered" : ""}${answerStateClass(question)}`;
    const title = `<p class="question-title"><span class="question-number">${index}.</span><span class="question-prompt">${escapeHtml(question.prompt)}</span></p>`;
    let options = "";
    if (question.type === "true_false") {
      options = `<div class="judge-options">${[["true", "正确"], ["false", "错误"]].map(([value, label]) => {
        const checked = String(saved) === value ? " checked" : "";
        return `<label class="choice-option judge-option"><input type="radio" name="${question.id}" value="${value}" data-question="${question.id}"${checked}><span class="option-content"><span class="option-key">${value === "true" ? "对" : "错"}</span><span>${label}</span></span></label>`;
      }).join("")}</div>`;
    } else {
      options = `<div class="option-list">${question.options.map((option) => {
        const isChecked = question.type === "multiple" ? (saved || []).includes(option.key) : saved === option.key;
        const inputType = question.type === "multiple" ? "checkbox" : "radio";
        return `<label class="choice-option"><input type="${inputType}" name="${question.id}" value="${option.key}" data-question="${question.id}"${isChecked ? " checked" : ""}><span class="option-content"><span class="option-key">${option.key}</span><span>${escapeHtml(option.text)}</span></span></label>`;
      }).join("")}</div>`;
    }
    const checkButton = question.type === "multiple" ? `<button class="check-answer-button" data-action="check" data-question="${question.id}">确认本题</button>` : "";
    return `<article class="question-card${cardClass}" id="question-${question.id}">${title}${options}<div class="question-controls">${checkButton}<div class="answer-feedback" data-feedback="${question.id}" aria-live="polite"></div></div></article>`;
  }

  function renderQuiz() {
    const { groups, name } = state.exam;
    let index = 0;
    const sections = Object.entries(groups).map(([type, questions]) => {
      const start = index + 1;
      const content = questions.map((question) => questionCard(question, ++index)).join("");
      const note = type === "multiple" ? "每题可能有多个正确答案，选择完成后请确认本题" : type === "true_false" ? "请选择正确或错误" : "每题只有一个正确答案，选择后立即判定";
      return `<section class="question-section" id="section-${type}">
        <div class="section-heading"><h2>${typeLabels[type]}</h2><span>${start}-${index} 题</span></div>
        <p class="section-note">${note}</p>${content}
      </section>`;
    }).join("");

    app.innerHTML = `<div class="app-shell">${topbar(name)}
      <div class="quiz-layout">
        <div class="quiz-main">
          <div class="quiz-meta"><div><h1>${name}</h1><p>本次共 100 题，题目已随机抽取</p></div><span class="progress-copy" id="progress-copy">已作答 ${answeredCount()} / 100 · 当前得分 ${currentScore()}</span></div>
          ${sections}
        </div>
        <aside class="sidebar"><h2 class="sidebar-title">答题导航</h2>
          <nav class="type-nav">${Object.entries(groups).map(([type, questions]) => `<a class="type-link" href="#section-${type}"><span>${typeLabels[type]}</span><strong>${questions.length}</strong></a>`).join("")}</nav>
          <div class="answer-summary" id="answer-summary">已作答 ${answeredCount()} 题<br>未作答 ${100 - answeredCount()} 题<br>当前得分 ${currentScore()} 分</div>
          <button class="primary-button" data-action="submit">提交并查看结果</button>
        </aside>
      </div>
    </div>`;
    state.timer = setInterval(updateTimer, 1000);
  }

  function updateTimer() {
    const timer = document.getElementById("timer");
    if (timer) timer.textContent = formatTime(elapsedSeconds());
  }

  function updateProgress() {
    const count = answeredCount();
    const score = currentScore();
    const progress = document.getElementById("progress-copy");
    const summary = document.getElementById("answer-summary");
    if (progress) progress.textContent = `已作答 ${count} / 100 · 当前得分 ${score}`;
    if (summary) summary.innerHTML = `已作答 ${count} 题<br>未作答 ${100 - count} 题<br>当前得分 ${score} 分`;
  }

  function updateQuestionFeedback(question) {
    const card = document.getElementById(`question-${question.id}`);
    const feedbackElement = card?.querySelector(`[data-feedback="${question.id}"]`);
    if (!card || !feedbackElement) return;
    const feedback = state.feedback[question.id];
    card.classList.remove("is-correct", "is-wrong");
    feedbackElement.className = "answer-feedback";
    feedbackElement.textContent = "";
    if (!feedback) return;
    const answerLabel = feedback.correct ? "回答正确，得 1 分" : `回答错误，正确答案：${answerText(question, question.type === "true_false" ? String(question.answer) : question.answer.split(""), "")}`;
    card.classList.add(feedback.correct ? "is-correct" : "is-wrong");
    feedbackElement.classList.add(feedback.correct ? "is-correct" : "is-wrong");
    if (question.promptZh) {
      feedbackElement.innerHTML = `${escapeHtml(answerLabel)}<div class="translation-block"><p><strong>题目中文：</strong>${escapeHtml(question.promptZh)}</p><p><strong>正确答案中文：</strong>${escapeHtml(answerTextZh(question, question.answer.split("")))}</p></div>`;
    } else {
      feedbackElement.textContent = answerLabel;
    }
  }

  function checkQuestion(question) {
    state.feedback[question.id] = { correct: isCorrect(question, state.answers[question.id]) };
    updateQuestionFeedback(question);
    updateProgress();
  }

  function handleAnswer(input) {
    const question = getAllQuestions().find((item) => item.id === input.dataset.question);
    if (question.type === "multiple") {
      const values = [...document.querySelectorAll(`input[data-question="${question.id}"]:checked`)].map((item) => item.value).sort();
      state.answers[question.id] = values;
    } else if (question.type === "true_false") {
      state.answers[question.id] = input.value;
    } else {
      state.answers[question.id] = input.value;
    }
    state.feedback[question.id] = null;
    const card = document.getElementById(`question-${question.id}`);
    card.classList.toggle("is-answered", Boolean(state.answers[question.id]) && (!Array.isArray(state.answers[question.id]) || state.answers[question.id].length > 0));
    updateQuestionFeedback(question);
    if (question.type !== "multiple") checkQuestion(question);
    updateProgress();
  }

  function isCorrect(question, answer) {
    if (!answer || (Array.isArray(answer) && answer.length === 0)) return false;
    if (question.type === "multiple") return Array.isArray(answer) && answer.join("") === question.answer;
    if (question.type === "true_false") return (answer === "true") === question.answer;
    return answer === question.answer;
  }

  function answerText(question, answer, emptyLabel) {
    if (!answer || (Array.isArray(answer) && answer.length === 0)) return emptyLabel;
    if (question.type === "true_false") return answer === "true" ? "正确" : "错误";
    const values = Array.isArray(answer) ? answer : [answer];
    return values.map((key) => {
      const option = question.options.find((item) => item.key === key);
      return option ? `${key}. ${option.text}` : key;
    }).join("；");
  }

  function answerTextZh(question, answer) {
    return answer.map((key) => {
      const option = question.options.find((item) => item.key === key);
      return option ? `${key}. ${option.textZh}` : key;
    }).join("；");
  }

  function submitExam() {
    clearInterval(state.timer);
    state.timer = null;
    const questions = getAllQuestions();
    const details = questions.map((question, index) => ({ number: index + 1, question, answer: state.answers[question.id], correct: isCorrect(question, state.answers[question.id]) }));
    state.result = { details, duration: elapsedSeconds() };
    state.resultFilter = "all";
    state.view = "result";
    renderResults();
  }

  function renderResults() {
    const { details, duration } = state.result;
    const correct = details.filter((item) => item.correct).length;
    const unanswered = details.filter((item) => !hasAnswer(item.answer)).length;
    const wrong = details.filter((item) => hasAnswer(item.answer) && !item.correct);
    const filter = state.resultFilter || "all";
    const filterLabels = { all: "全部答题情况", correct: "答对题目", wrong: "答错题目", unanswered: "未作答题目" };
    const selectedDetails = filter === "correct" ? details.filter((item) => item.correct)
      : filter === "wrong" ? wrong
        : filter === "unanswered" ? details.filter((item) => !hasAnswer(item.answer))
          : details;
    const resultCard = ({ number, question, answer, correct: isAnswerCorrect }) => {
      const answered = hasAnswer(answer);
      const statusClass = answered ? (isAnswerCorrect ? "is-correct" : "is-wrong") : "is-unanswered";
      const statusText = answered ? (isAnswerCorrect ? "回答正确" : "回答错误") : "未作答";
      const correctAnswer = question.type === "true_false" ? String(question.answer) : question.answer.split("");
      const chineseReview = question.promptZh ? `<p class="question-translation"><strong>题目中文：</strong>${escapeHtml(question.promptZh)}</p>` : "";
      const yourAnswerZh = question.promptZh ? `<br><span class="answer-translation">${escapeHtml(hasAnswer(answer) ? answerTextZh(question, Array.isArray(answer) ? answer : [answer]) : "未作答")}</span>` : "";
      const correctAnswerZh = question.promptZh ? `<br><span class="answer-translation">${escapeHtml(answerTextZh(question, correctAnswer))}</span>` : "";
      return `<article class="result-card ${statusClass}"><h3><span>${number}. ${typeLabels[question.type]}</span><span class="result-status">${statusText}</span></h3><p>${escapeHtml(question.prompt)}</p>${chineseReview}<div class="answer-pair"><div class="your-answer"><strong>你的答案</strong><br>${escapeHtml(answerText(question, answer, "未作答"))}${yourAnswerZh}</div><div class="right-answer"><strong>正确答案</strong><br>${escapeHtml(answerText(question, correctAnswer, ""))}${correctAnswerZh}</div></div></article>`;
    };
    const wrongSummary = wrong.length ? wrong.map(resultCard).join("") : '<div class="wrong-empty">本次没有答错题目。</div>';
    app.innerHTML = `<div class="app-shell">${topbar("")}
      <section class="result-wrap">
        <div class="result-head"><div><p class="eyebrow">${state.exam.name}</p><h1 class="result-title">本次训练完成</h1><p class="result-copy">用时 ${formatTime(duration)}，以下是全部 100 题的作答结果与正确答案。</p></div>
          <div class="score-panel"><p class="score-label">本次得分</p><div class="score">${correct}<small> / 100</small></div><p class="score-note">每题 1 分，按正确题数计分</p></div>
        </div>
        <div class="result-stats"><button type="button" class="stat${filter === "all" ? " is-selected" : ""}" data-action="filter-result" data-filter="all"><strong>${details.length}</strong><span>全部</span></button><button type="button" class="stat${filter === "correct" ? " is-selected" : ""}" data-action="filter-result" data-filter="correct"><strong>${correct}</strong><span>答对</span></button><button type="button" class="stat${filter === "wrong" ? " is-selected" : ""}" data-action="filter-result" data-filter="wrong"><strong>${wrong.length}</strong><span>答错</span></button><button type="button" class="stat${filter === "unanswered" ? " is-selected" : ""}" data-action="filter-result" data-filter="unanswered"><strong>${unanswered}</strong><span>未作答</span></button></div>
        ${filter === "all" ? `<h2 class="wrong-title">错题统计（${wrong.length} 题）</h2><p class="wrong-summary-copy">集中回顾本次实际答错的题目，下面标注了你的答案和正确答案。</p><div class="wrong-list">${wrongSummary}</div>` : ""}
        <div class="review-heading"><h2 class="review-title">${filterLabels[filter]}</h2><span>${selectedDetails.length} 题</span></div>
        <div class="filtered-results">${selectedDetails.map(resultCard).join("") || '<div class="wrong-empty">这里暂时没有题目。</div>'}</div>
        <div class="result-actions"><button class="primary-button" data-action="restart">再次随机组卷</button><button class="secondary-button" data-action="home">返回题库选择</button></div>
      </section>
    </div>`;
  }

  app.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const { action, bank } = button.dataset;
    if (action === "enter") { state.view = "home"; renderHome(); window.scrollTo({ top: 0 }); }
    if (action === "start") startExam(bank);
    if (action === "submit") submitExam();
    if (action === "filter-result") {
      state.resultFilter = button.dataset.filter || "all";
      renderResults();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (action === "check") {
      const question = getAllQuestions().find((item) => item.id === button.dataset.question);
      if (question) checkQuestion(question);
    }
    if (action === "restart") startExam(state.exam.bank);
    if (action === "home" || action === "quit") { state = { view: "home", exam: null, answers: {}, startedAt: null, timer: null }; renderHome(); }
  });

  app.addEventListener("change", (event) => {
    if (event.target.matches("input[data-question]")) handleAnswer(event.target);
  });

  renderWelcome();
}());
