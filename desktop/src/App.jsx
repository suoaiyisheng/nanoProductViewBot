import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  MainContainer,
  Sidebar,
  ChatContainer,
  MessageList,
  Message,
  MessageInput
} from "@chatscope/chat-ui-kit-react";

const defaultMessages = [
  {
    id: 1,
    sender: "assistant",
    content: "欢迎！这是最小 MVP 的静态聊天面板。"
  },
  {
    id: 2,
    sender: "assistant",
    content: "你可以导入项目并在右侧预览本地 dev server。"
  }
];

export default function App() {
  const [messages, setMessages] = useState(defaultMessages);
  const [input, setInput] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [sandbox, setSandbox] = useState(null);
  const useSandbox = true;
  const [installCmd, setInstallCmd] = useState("pnpm install");
  const [devCmd, setDevCmd] = useState("pnpm dev");
  const [port, setPort] = useState("5173");
  const [logs, setLogs] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const isElectron = typeof window !== "undefined" && Boolean(window.mvp);
  const webviewRef = useRef(null);

  useEffect(() => {
    let unsubscribe = null;

    window.mvp?.getState().then((state) => {
      if (state?.repoPath) setRepoPath(state.repoPath);
      if (state?.sandbox) setSandbox(state.sandbox);
    });

    if (window.mvp?.onDevLog) {
      unsubscribe = window.mvp.onDevLog((msg) => {
        setLogs((prev) => prev + msg);
      });
    }

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, []);

  const previewUrl = useMemo(() => {
    if (!port) return "";
    return `http://127.0.0.1:${port}`;
  }, [port]);

  useEffect(() => {
    if (!isElectron || !webviewRef.current || !previewUrl) return;
    const view = webviewRef.current;

    const handleFail = (event) => {
      setPreviewError(`预览加载失败: ${event.errorDescription || "unknown error"} (code ${event.errorCode})`);
    };
    const handleReady = () => {
      setPreviewError("");
    };

    view.addEventListener("did-fail-load", handleFail);
    view.addEventListener("dom-ready", handleReady);
    return () => {
      view.removeEventListener("did-fail-load", handleFail);
      view.removeEventListener("dom-ready", handleReady);
    };
  }, [isElectron, previewUrl]);

  const handleSend = (text) => {
    if (!text.trim()) return;
    const next = {
      id: Date.now(),
      sender: "user",
      content: text.trim()
    };
    setMessages((prev) => [...prev, next]);
    setInput("");
  };

  const handleClone = async () => {
    setError("");
    setBusy(true);
    try {
      const res = await window.mvp.cloneRepo(repoUrl.trim());
      setRepoPath(res.repoPath);
      setSandbox(null);
      const settings = await window.mvp.decideProjectStart(res.repoPath);
      if (settings?.installCmd) setInstallCmd(settings.installCmd);
      if (settings?.devCmd) setDevCmd(settings.devCmd);
      if (settings?.preferredPort) setPort(settings.preferredPort);
      if (settings?.source === "fallback" && settings?.reason) {
        setLogs((prev) => `${prev}[planner:fallback] ${settings.reason}\n`);
      }
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStart = async () => {
    setError("");
    setBusy(true);
    setLogs("");
    try {
      const settings = await window.mvp.decideProjectStart(repoPath);
      const nextInstallCmd = settings?.installCmd || installCmd;
      const nextDevCmd = settings?.devCmd || devCmd;
      setInstallCmd(nextInstallCmd);
      setDevCmd(nextDevCmd);
      if (settings?.preferredPort) setPort(settings.preferredPort);
      if (settings?.source === "fallback" && settings?.reason) {
        setLogs((prev) => `${prev}[planner:fallback] ${settings.reason}\n`);
      }
      let sandboxPath = sandbox?.sandboxPath || "";
      if (useSandbox && !sandboxPath) {
        const res = await window.mvp.createSandbox(repoPath);
        setSandbox(res);
        sandboxPath = res?.sandboxPath || "";
      }
      const targetPath = useSandbox && sandboxPath ? sandboxPath : repoPath;
      const started = await window.mvp.startDevServer(targetPath, nextInstallCmd, nextDevCmd);
      if (started?.port) setPort(started.port);
      if (started?.devCmd) setDevCmd(started.devCmd);
      setPreviewError("");
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setError("");
    setBusy(true);
    try {
      await window.mvp.stopDevServer();
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSandbox = async () => {
    setError("");
    setBusy(true);
    try {
      const res = await window.mvp.createSandbox(repoPath);
      setSandbox(res);
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApplySandbox = async () => {
    setError("");
    setBusy(true);
    try {
      await window.mvp.applySandbox();
      setSandbox(null);
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardSandbox = async () => {
    setError("");
    setBusy(true);
    try {
      await window.mvp.discardSandbox();
      setSandbox(null);
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app-shell">
      <div className="left-panel">
        <div className="panel-header">
          <div>
            <h1>Nanobot MVP</h1>
            <p>左侧对话，右侧预览</p>
          </div>
          <div className="status">
            {busy ? "处理中..." : "就绪"}
          </div>
        </div>

        <div className="controls">
          <label>
            Git 仓库地址
            <input
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/user/repo.git"
            />
          </label>
          <button onClick={handleClone} disabled={!repoUrl || busy}>
            克隆项目
          </button>

          <label>
            当前项目路径
            <input value={repoPath} readOnly placeholder="尚未克隆" />
          </label>

          <div className="sandbox-row">
            <span>沙箱模式（默认开启）</span>
            <button onClick={handleCreateSandbox} disabled={!repoPath || busy}>
              创建沙箱
            </button>
          </div>

          <label>
            沙箱路径
            <input value={sandbox?.sandboxPath || ""} readOnly placeholder="尚未创建" />
          </label>
          <div className="sandbox-actions">
            <button onClick={handleApplySandbox} disabled={!sandbox || busy}>
              应用沙箱变更
            </button>
            <button onClick={handleDiscardSandbox} disabled={!sandbox || busy}>
              丢弃沙箱
            </button>
          </div>

          <div className="cmd-grid">
            <label>
              自动启动策略
              <input value={`${installCmd} | ${devCmd} | port:${port}`} readOnly />
            </label>
            <div className="button-row">
              <button onClick={handleStart} disabled={!repoPath || busy}>
                启动预览
              </button>
              <button onClick={handleStop} disabled={busy}>
                停止预览
              </button>
            </div>
          </div>

          {error ? <div className="error">{error}</div> : null}
        </div>

        <MainContainer className="chat-container">
          <Sidebar position="left" className="chat-sidebar">
            <div className="chat-sidebar-inner">
              <h2>对话</h2>
              <p>静态面板，占位 MVP</p>
            </div>
          </Sidebar>
          <ChatContainer>
            <MessageList>
              {messages.map((msg) => (
                <Message
                  key={msg.id}
                  model={{
                    message: msg.content,
                    direction: msg.sender === "user" ? "outgoing" : "incoming",
                    sender: msg.sender
                  }}
                />
              ))}
            </MessageList>
            <MessageInput
              placeholder="输入需求或问题..."
              value={input}
              onChange={setInput}
              onSend={handleSend}
            />
          </ChatContainer>
        </MainContainer>

        <div className="logs">
          <div className="logs-title">Dev Server Logs</div>
          <pre>{logs || "(暂无日志)"}</pre>
        </div>
      </div>

      <div className="right-panel">
        <div className="preview-header">
          <h2>Preview</h2>
          <div className="preview-url">{previewUrl || "未设置端口"}</div>
        </div>
        <div className="preview-body">
          {previewError ? <div className="preview-error">{previewError}</div> : null}
          {previewUrl ? (
            isElectron ? (
              <webview ref={webviewRef} title="preview" src={previewUrl} />
            ) : (
              <iframe title="preview" src={previewUrl} />
            )
          ) : (
            <div className="preview-placeholder">请输入端口并启动预览</div>
          )}
        </div>
      </div>
    </div>
  );
}
