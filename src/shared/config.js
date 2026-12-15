/**
 * config.js — 配置层
 * 职责：默认配置、chrome.storage 读写、跨页面实时同步。
 * 设计：内存中保留一份 config 快照供热路径读取，storage 变更时自动刷新。
 */
(function () {
  'use strict';

  const NS = globalThis.CAuto;
  if (NS.config) return;

  const DEFAULTS = {
    autoPlay: true,
    enabled: true, // 总开关
    mute: true, // 课程标签页静音，媒体静音保留为自动播放兜底
    rate: 1, // 播放倍速
    skipQuiz: true, // 遇到题目弹窗尝试跳过
    quizMode: 'ai', // 题目处理方式：skip 跳过 / manual 人工作答 / ai 自动作答
    aiShowOnly: false, // 兼容旧配置；AI 始终直接填入答案
    quizWorkflowVersion: 2,
    autoSubmitPolicyVersion: 1,
    autoSubmitQuiz: false, // 全部填入并核验后自动提交；默认关闭
    autoReadMaterials: true, // 按正常页面控件激活、滚动文档；仍等平台确认完成
    jumpOnTaskDone: true, // 出现「任务点已完成」标记即跳转，不等视频播完
    stayInPage: true, // 一页多任务点时先刷完本页再翻页
    finishThreshold: 1.2, // 距结尾剩余多少秒视为播放完成
    completeRatio: 0.99, // 播放进度达到该比例即视为完成（提前跳转，留 1% 余量防任务点未保存）
    nextTextPattern: '下一|下节|下章|下集|下课|继续学习|继续观看|下一个|next',
    navigateTimeout: 20000, // 点击后等待新视频的最长时间（毫秒）
    pollInterval: 1500, // 主循环轮询间隔（毫秒）
    maxRetries: 3, // 跳转失败重试次数
  };

  function normalizeSettings(settings) {
    const next = Object.assign({}, DEFAULTS, settings || {});
    if (!settings || settings.quizWorkflowVersion !== 2) next.quizMode = 'ai';
    next.aiShowOnly = false;
    next.autoSubmitQuiz = !!(settings && settings.autoSubmitPolicyVersion === 1 && settings.autoSubmitQuiz === true);
    next.autoSubmitPolicyVersion = 1;
    next.quizWorkflowVersion = 2;
    return next;
  }
  const config = normalizeSettings();
  NS.config = config;
  NS.playbackEnabled = () => config.enabled && config.autoPlay !== false && (!NS.SiteScope || NS.SiteScope.active);
  NS.DEFAULTS = DEFAULTS;

  /** 从 storage 载入配置，失败则用默认值兜底 */
  NS.loadConfig = function loadConfig() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ settings: null }, (res) => {
          if (res && res.settings) {
            Object.keys(DEFAULTS).forEach((key) => {
              const val = res.settings[key];
              if (val !== undefined && val !== null) config[key] = val;
            });
          }
          const next = normalizeSettings(res && res.settings);
          Object.assign(config, next);
          if (!res || !res.settings || res.settings.quizWorkflowVersion !== 2 || res.settings.aiShowOnly !== false || res.settings.autoSubmitPolicyVersion !== 1) {
            chrome.storage.local.set({ settings: next });
          }
          resolve(config);
        });
      } catch (e) {
        resolve(config);
      }
    });
  };

  /** 写入配置（局部更新），popup 与 content 共用同一份 storage */
  NS.patchConfig = function patchConfig(patch) {
    Object.assign(config, normalizeSettings(Object.assign({}, config, patch || {})));
    try {
      chrome.storage.local.set({ settings: Object.assign({}, config) });
    } catch (e) {
      /* 上下文失效时忽略 */
    }
  };

  /** 订阅配置变更，实现多标签页实时生效 */
  NS.onConfigChange = function onConfigChange(handler) {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.settings) return;
        const next = changes.settings.newValue || {};
        Object.keys(DEFAULTS).forEach((key) => {
          if (next[key] !== undefined && next[key] !== null) config[key] = next[key];
        });
        Object.assign(config, normalizeSettings(next));
        if (typeof handler === 'function') handler(config);
      });
    } catch (e) {
      /* 忽略 */
    }
  };
})();
