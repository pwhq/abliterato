"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { trashName } = require("../platform");
const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { assertWorkspaceWindow } = require('../ipc');
const { Workspace, LIVE } = require("./workspace");
const { Computer } = require('./computer');
const { randomUUID } = require('node:crypto');
const { folderGrant } = require("./files");
const { readable } = require("./chat-references");
const { entries, resolveItem, galleryList, textPreview, exportName, exportItem } = require('./gallery');
const { catalog, installedModels, importedModel, installChat, localProcess } = require("./models");
const { webRequest, vpnActive } = require("./web");

function registerWorkspace(P, { send, notify, image, trashItem, forgetFiles, backgroundChanged, log, complete, external, needChat }) {
  const grants = new Map();
  const computers = new Map();
  const closingComputers = new Map();
  function openComputer(id) {
    if (!computers.has(id)) {
      const opening = Promise.resolve(closingComputers.get(id)).then(() => new Computer(space.home, id).ready()).catch(error => {
        if (computers.get(id) === opening) computers.delete(id);
        throw error;
      });
      computers.set(id, opening);
    }
    return computers.get(id);
  }
  async function closeComputer(id) {
    const opening = computers.get(id);
    if (!opening) return closingComputers.get(id);
    computers.delete(id);
    const closing = opening.then(computer => computer.close(), () => {});
    closingComputers.set(id, closing);
    try { await closing; } finally { if (closingComputers.get(id) === closing) closingComputers.delete(id); }
  }
  async function connected(id, driver, revision) {
    const t = space.thread(id), access = t.computer;
    if (t.parentId || !access || space.undoing.has(id) || (driver && driver !== access.driver) || (revision && revision !== access.revision))
      throw new Error('Computer control changed. Open Computer to check who has control.');
    const computer = await openComputer(id);
    if (t.deleted || t.computer !== access || computer.closed || space.undoing.has(id)) throw new Error('The computer connection changed.');
    return computer;
  }
  const excluded = [
    P.DATA,
    P.LIB,
    P.WORKERS,
    P.CLI,
    P.VENV,
    P.RUNTIME_SRC,
    path.dirname(__dirname),
    ...["workspace-data", "models", "loras"].map((name) => path.join(P.HOME, name)),
  ].map((file) => (fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file)));
  let download = null;
  const models = (imports) => installedModels(P, imports);
  const desktop = async (request, signal) => {
    if (request.operation === "permission" && process.platform !== "darwin")
      throw new Error("This permission is only used on macOS.");
    const linux = process.platform === "linux";
    const binary = linux
      ? "/usr/bin/python3"
      : path.join(P.WORKERS, process.platform === "win32" ? "abliterato-controls.exe" : "abliterato-controls");
    const args = linux ? ["-I", path.join(P.WORKERS, "controls-linux.py")] : [];
    const acting = request.operation === 'press' || request.operation === 'set';
    try {
      const reply = JSON.parse(await localProcess(binary, args, JSON.stringify(request), { signal, timeout: 25000 }));
      if (acting && reply?.completed !== true) throw Object.assign(new Error('Missing action result.'), { code: 'WORKER_PROTOCOL' });
      return reply;
    } catch (error) {
      if (acting && (error instanceof SyntaxError || error.code?.startsWith('WORKER_'))) {
        throw Object.assign(new Error('The app action lost its reply. Abliterato cannot confirm whether it happened. Check the result before asking again.', { cause: error }), { uncertain: true });
      }
      throw error;
    }
  };
  let lastStream = 0,
    streamTimer = null,
    pendingStream = null;
  let listedChat, listedItems;
  const changed = () => {
    // A fresh snapshot includes the current stream. Don't replay the previous step's buffered text after it.
    clearTimeout(streamTimer);
    streamTimer = null;
    pendingStream = null;
    listedItems = null;
    send({ type: "workspace-changed" });
  };
  const sendStream = (event) => {
    lastStream = Date.now();
    pendingStream = null;
    streamTimer = null;
    send(event);
  };
  const space = new Workspace(P.HOME, {
    outputs: P.OUT,
    forgetFiles,
    models,
    complete,
    countTokens: (model, messages, signal) => complete(model, messages, signal, undefined, undefined, null, { countOnly: true }),
    image,
    trashItem,
    desktop,
    closeComputer,
    computerFolder: id => {
      const t = space.thread(id);
      if (t.computer?.driver !== 'agent') return null;
      return folderGrant(path.join(space.home, 'computers', id, 'files'));
    },
    computerTool: async (id, call, signal) => (await connected(id, 'agent')).prepare(call, signal),
    computerApply: async (id, review, signal) => (await connected(id, 'agent')).apply(review, signal,
      request => space.host.web(request, signal, space.thread(id), true)),
    appGrant: (id) => {
      const t = space.data.threads.find((item) => item.id === id);
      return grants.get(id) || (t?.parentId ? grants.get(t.parentId) : null);
    },
    changed,
    notify: (thread, kind) => notify(kind, { threadId: thread.id }),
    log,
    routineStarted: () => setBackground(true),
    // An approved web request. With the VPN option on, it waits for a VPN like everything else that goes online.
    web: async (request, signal, chat, documentOnly = false) => {
      if (!(await mayGoOnline()))
        throw new Error(
          "No VPN is connected, and Abliterato is set to go online only through one. Connect your VPN, then ask again.",
        );
      log("web request", request.method, request.url);
      return webRequest(request, {
        signal,
        documentOnly,
        followCrossOrigin: (url, method) => {
          const current = space.context(space.thread(chat.id));
          return !space.needsApproval(current, current.task, { name: 'web_request', request: { url, method } });
        },
      });
    },
    needChat,
    // Chat files that would not open: check every byte of the copy on disk and fetch again whatever is wrong.
    // Resolves true when something had to be downloaded.
    repairChat: async (id, signal, onPercent) => {
      if (!catalog.some((item) => item.id === id)) return false; // a file the person added: nothing to compare it with
      if (!(await mayGoOnline()))
        throw new Error(
          "Chat needs a fresh copy of its files, and no VPN is connected. Connect your VPN, then try again.",
        );
      const progress = (p) =>
        p.totalBytes && p.doneBytes < p.totalBytes && onPercent(Math.floor((100 * p.doneBytes) / p.totalBytes));
      return (await installChat(P, id, signal, progress, true)).fetched;
    },
    // Still not starting: download the smallest option this computer can run that has not already failed.
    fetchChat: async (failed, signal, onPercent) => {
      if (!(await mayGoOnline()))
        throw new Error("Chat needs different files, and no VPN is connected. Connect your VPN, then try again.");
      const ram = require("node:os").totalmem() / 2 ** 30;
      const next = [...catalog]
        .sort((a, b) => a.file.size - b.file.size)
        .find((item) => !failed.includes(item.id) && ram >= item.memoryGB);
      if (!next) return null;
      await installChat(
        P,
        next.id,
        signal,
        (p) => p.totalBytes && onPercent(Math.floor((100 * p.doneBytes) / p.totalBytes)),
      );
      return next.name;
    },
    stream: (id, task, text, thoughts) => {
      const event = { type: "workspace-stream", id, task, text, thoughts },
        wait = 75 - (Date.now() - lastStream);
      if (wait <= 0) {
        if (streamTimer) clearTimeout(streamTimer);
        sendStream(event);
      } else {
        pendingStream = event;
        if (!streamTimer) streamTimer = setTimeout(() => pendingStream && sendStream(pendingStream), wait);
      }
    },
  });
  const mayGoOnline = async () => !space.data.vpnOnly || (await vpnActive());
  // A crashed Docker client is not proof that its shell stopped. Reap the
  // previous container on recovery, even if nobody reopens the live view.
  for (const t of space.data.threads) {
    if (t.computer && t.task?.status === 'error' && t.task.call?.name === 'computer_command')
      void openComputer(t.id).catch(error => log('computer recovery', error.message));
  }
  function handle(name, fn) {
    ipcMain.handle("workspace:" + name, async (event, ...args) => {
      try {
        assertWorkspaceWindow(event);
        return { ok: true, value: await fn(...args) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    });
  }
  handle("state", (id) => {
    const t = space.data.threads.find((t) => t.id === id) || space.data.threads[0];
    const choices = models(space.data.imports);
    return {
      background: space.data.background,
      autoCompact: space.data.autoCompact !== false,
      download: download?.progress || external.progress(),
      platform: process.platform,
      threads: space.data.threads
        .filter((t) => !t.parentId)
        .map((t) => ({
          id: t.id,
          title: t.title,
          referenceTime: t.messages.findLast(readable)?.time,
          state: t.task?.status,
          scheduled: !!t.routine,
        })),
      thread: {
        id: t.id,
        title: t.title,
        parentId: t.parentId || null,
        chatMode: space.context(t).chatMode || 'chat',
        askBeforeEachStep: space.asksBeforeEachStep(space.context(t)),
        allowedSites: space.context(t).allowedSites || [],
        canUndoMessages: space.canUndoMessages(t),
        messages: t.messages,
        compactPending: !!t.compactPending,
        attachments: t.attachments,
        later: t.later || [],
        waitingAfterUndo: !!t.waitingAfterUndo,
        folder: (t.parentId ? space.data.threads.find((item) => item.id === t.parentId)?.folder : t.folder)?.root,
        app: grants.get(t.id) || (t.parentId ? grants.get(t.parentId) : null),
        computer: t.computer || null,
        chatModel: t.chatModel,
        imageModel: t.imageModel,
        quality: t.quality,
        routine: t.routine,
        task: t.task && {
          id: t.task.id,
          status: t.task.status,
          activity: t.task.activity,
          goalId: t.task.goalId,
          goalBlocked: t.task.goalBlocked,
          recoveryPaused: t.task.recoveryPaused,
          computerWait: !!t.task.computerWait,
          partial: t.task.partial,
          thoughts: t.task.thoughts,
          replyPhase: t.task.replyPhase,
          tool: t.task.inFlight?.call?.name,
          imageProgress: t.task.inFlight?.imageProgress,
          review: space.reviewForDisplay(t),
          question: t.task.question,
          prompt: t.task.prompt,
          mode: t.task.mode,
          helper: !!t.parentId,
        },
      },
      askBeforeEachStepDefault: space.data.askBeforeEachStepDefault !== false,
      helpers: t.parentId
        ? []
        : space.data.threads
            .filter((child) => child.parentId === t.id)
            .map((child) => ({
              id: child.id,
              title: child.title,
              status: child.task?.status || "idle",
              activity: child.task?.activity || "",
              createdAt: child.helper?.createdAt || child.task?.time || 0,
              summary: child.messages.findLast((m) => m.role === "assistant")?.text || "",
              partial: child.task?.partial || "",
              review: space.reviewForDisplay(child),
            })),
      models: {
        chat: choices.chat.map(({ file, ...rest }) => rest),
        image: choices.image.map(({ id, name, detail }) => ({ id, name, detail })),
      },
    };
  });
  handle("new", () => space.newChat());
  handle("rename", (id, name) => {
    if (typeof name !== "string" || !name.trim() || name.length > 80)
      throw new Error("Enter a chat name of up to 80 characters.");
    const t = space.thread(id);
    t.title = name.trim();
    space.persist(t);
  });
  handle("remove", async (id) => {
    const t = space.idle(id);
    const files = space.artifacts.trashCandidates(t);
    if (space.isBlank(id) && !files.length) return space.remove(id);
    const { response } = await dialog.showMessageBox({
      type: "question",
      message: `Delete “${t.title}”?`,
      detail: [
        "This deletes the chat and its helpers, attachments, transcripts, undo copies and generated pictures. Items shared with another chat are kept.",
        t.computerUsed ? 'Its private computer files and browser profile will also be deleted.' : null,
        files.length ? `These unchanged files created in your connected folder will also move to ${trashName}:\n${files.map(row => row.file).join('\n')}` : null,
        "Originals, files changed since the chat saved them, and copies you exported are kept.",
      ].filter(Boolean).join('\n\n'),
      buttons: ["Cancel", "Delete Chat"],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) {
      await space.remove(id, files);
      grants.delete(id);
    }
  });
  handle("branch", (id, messageId) => space.branch(id, messageId));
  handle("undo-request", async (id, messageId, hasDraftText) => {
    const info = space.undoRequestInfo(id, messageId);
    const details = [
      info.stopsWork ? 'Undo stops work in this chat and its helpers first.' : null,
      info.finishingAction ? 'The action already underway will finish before the chat rewinds.' : null,
      space.thread(id).later?.length ? 'Waiting messages stay queued until you send again.' : null,
      `Undo removes this message${info.laterMessages ? ` and the ${info.laterMessages} message${info.laterMessages === 1 ? '' : 's'} after it` : ''} and returns its text and attachments to the chat input.`,
      hasDraftText || space.thread(id).attachments.length ? 'This replaces your current draft.' : null,
      info.fileChanges ? "File changes made from this point will be reversed where possible. Files changed outside the chat will be left untouched." : null,
      info.unrecorded ? "File changes without a saved undo record will remain in place." : null,
      info.hasApp ? "App actions already taken cannot be undone." : null,
      info.hasWeb ? "Information already sent online cannot be withdrawn." : null,
      info.hasRoutine ? "Any routines started or stopped since this message will remain as they are." : null,
      info.hasPictures ? "Pictures already made will be kept." : null
    ].filter(Boolean).join("\n\n");
    const { response } = await dialog.showMessageBox({
      type: "warning",
      message: "Undo back to this message?",
      detail: details,
      buttons: ["Cancel", "Undo"],
      defaultId: 0,
      cancelId: 0
    });
    if (response !== 1) return null;
    return space.undoRequest(id, messageId, info.lastMessageId, info.stopsWork ? info.taskId : undefined);
  });
  handle("locate", (id) => shell.showItemInFolder(space.transcript(id)));
  const galleryThread = id => space.context(space.thread(id));
  // Keep only the last chat's references, never a cached grant, path resolution or file stat.
  function galleryEntries(thread) {
    if (!listedItems || listedChat !== thread.id) {
      listedChat = thread.id;
      listedItems = entries(thread);
    }
    return listedItems;
  }
  function gallerySource(id, fileId) {
    const thread = galleryThread(id), item = galleryEntries(thread).get(fileId);
    return { ...resolveItem(P, thread, item), item };
  }
  handle('gallery', id => {
    const thread = galleryThread(id);
    return galleryList(P, thread, galleryEntries(thread));
  });
  handle('gallery-text', (id, fileId) => textPreview(gallerySource(id, fileId)));
  handle('gallery-reveal', (id, fileId) => shell.showItemInFolder(gallerySource(id, fileId).file));
  handle('gallery-save', async (id, fileIds, multiple = false) => {
    if (!Array.isArray(fileIds) || !fileIds.length || (!multiple && fileIds.length !== 1)) throw new Error('Choose a file to save.');
    const ids = [...new Set(fileIds)];
    const initial = gallerySource(id, ids[0]);
    const choice = multiple
      ? await dialog.showOpenDialog({ title: 'Save Selected Files', properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showSaveDialog({ title: 'Save As', defaultPath: exportName(initial.item.name) });
    if (choice.canceled) return { canceled: true };
    let saved = 0;
    try {
      for (const key of ids) {
        const source = gallerySource(id, key); // Revalidate membership and folder access after the chooser.
        await exportItem(source, multiple ? choice.filePaths[0] : choice.filePath, multiple ? source.item.name : undefined);
        ++saved;
      }
    } catch (e) { throw new Error(`${saved ? `Saved ${saved} of ${ids.length} files. ` : ''}${e.message}`); }
    return { saved };
  });
  let galleryWindow = null;
  handle('gallery-fullscreen', (id, enter) => {
    space.thread(id);
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (!win || win.isDestroyed()) return;
    if (enter && !galleryWindow && !win.isFullScreen()) {
      galleryWindow = win;
      win.once('leave-full-screen', () => {
        galleryWindow = null;
        send({ type: 'gallery-left-fullscreen' });
      });
      win.setFullScreen(true);
    } else if (!enter && galleryWindow === win) win.setFullScreen(false);
  });
  handle("send", (id, text, mentions) => space.say(id, text, mentions));
  handle("compact", (id) => space.requestCompaction(id));
  handle("auto-compact", (on) => space.setAutoCompact(on));
  handle("set-mode", async (id, mode) => {
    const thread = space.thread(id);
    if (!space.familyBusy(thread)) return space.setChatMode(id, mode);
    const work = () => space.data.threads.filter(t => t.id === id || t.parentId === id).map(t => t.task?.id).join(':');
    const before = work();
    const { response } = await dialog.showMessageBox({ type: 'question', message: 'Stop work and switch modes?',
      detail: 'This stops the current turn and its helpers. Finished steps stay in the chat.',
      buttons: ['Cancel', 'Stop and Switch'], defaultId: 0, cancelId: 0 });
    if (response === 1 && before === work()) space.setChatMode(id, mode, true);
  });
  handle("plan-suggestion", (id, messageId) => space.acceptPlanSuggestion(id, messageId));
  handle("plan-suggestion-dismiss", (id, messageId) => space.dismissPlanSuggestion(id, messageId));
  handle("edit-plan", (id, revision, plan) => space.editPlan(id, revision, plan));
  handle("start-plan", (id, revision) => space.startPlan(id, revision));
  handle("edit-goals", (id, goalId, revision, titles) => space.editGoals(id, goalId, revision, titles));
  handle("helper-message", (id, childId, text) => space.messageHelper(id, childId, text));
  handle("helper-stop", (id, childId) => space.stopHelper(id, childId));
  handle("helper-review", (id, childId, ticket, yes, remember) => space.reviewHelper(id, childId, ticket, yes === true, remember));
  async function confirmSkipAsking() {
    const { response, checkboxChecked } = await dialog.showMessageBox({
      type: "warning",
      message: "Stop asking before each step?",
      detail: "Abliterato can change files in chosen folders, act in connected apps and go online without stopping each time. Web requests can send information; app actions cannot be undone.",
      checkboxLabel: "I understand, and want Abliterato to continue without asking",
      checkboxChecked: false,
      buttons: ["Keep Asking", "Stop Asking"],
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1 && checkboxChecked;
  }
  handle("ask-steps", async (id, ask) => {
    const thread = space.thread(id), wants = ask === true;
    if (thread.parentId) throw new Error("Change approval settings in the main chat.");
    if (!wants && space.asksBeforeEachStep(thread) && !(await confirmSkipAsking())) return space.asksBeforeEachStep(thread);
    return space.setAskBeforeEachStep(id, wants);
  });
  handle("ask-default", async (ask) => {
    const wants = ask === true;
    if (!wants && space.data.askBeforeEachStepDefault !== false && !(await confirmSkipAsking())) return space.data.askBeforeEachStepDefault !== false;
    return space.setAskBeforeEachStepDefault(wants);
  });
  handle("allow-site-remove", (id, origin) => space.removeAllowedSite(id, origin));
  handle("later", (id, text, mentions) => space.later(id, text, false, mentions));
  handle("unlater", (id, item) => space.unlater(id, item));
  handle("send-later", (id) => space.next(space.thread(id), true));
  handle("stop", (id) => space.stop(id));
  handle("pause", (id) => space.pause(id));
  handle("resume", (id) => space.resume(id));
  handle("review", (id, ticket, yes, remember) => space.decide(id, ticket, yes === true, remember));
  handle('answer-questions', (id, ticket, answers) => space.answerQuestions(id, ticket, answers));
  handle("routine", (id, cadence, text, mode, first) => space.setRoutine(id, cadence, text, mode, first));
  const setBackground = (enabled) => {
    const value = enabled === true;
    backgroundChanged(value);
    space.data.background = value;
    space.persist();
  };
  handle("background", setBackground);
  handle("folder", async (id, remove) => {
    if (remove) {
      space.stop(id);
      space.thread(id).folder = null;
      space.persist();
      return;
    }
    space.accessThread(id);
    const choice = await dialog.showOpenDialog({
      title: "Choose a folder for this chat",
      properties: ["openDirectory"],
    });
    if (!choice.canceled) {
      const t = space.accessThread(id);
      t.folder = folderGrant(choice.filePaths[0], excluded);
      space.persist(t);
      if (t.task?.goalBlocked) space.resume(id);
    }
  });
  handle("attach", async (id) => {
    space.idle(id);
    const choice = await dialog.showOpenDialog({
      title: "Attach pictures or text files",
      properties: ["openFile", "multiSelections"],
    });
    if (!choice.canceled) space.attach(id, choice.filePaths);
  });
  handle("drop", (id, files) => {
    if (!Array.isArray(files) || files.length > 10) throw new Error("Choose up to ten files.");
    space.attach(id, files);
  });
  handle("detach", (id, fileId) => space.detach(id, fileId));
  handle("use-image", (id, fileId) => {
    space.idle(id);
    const source = gallerySource(id, fileId);
    if (source.item.kind !== 'image') throw new Error('Choose a picture in this chat.');
    space.attach(id, [source.file]);
  });
  handle("models", (id, chat, image, quality) => {
    const t = space.idle(id),
      choices = models(space.data.imports);
    if (
      (chat !== "auto" && !choices.chat.some((m) => m.id === chat)) ||
      !choices.image.some((m) => m.id === image) ||
      !["draft", "fast", "hq"].includes(quality)
    )
      throw new Error("That choice is no longer available.");
    Object.assign(t, { chatModel: chat, imageModel: image, quality });
    space.persist();
  });
  handle("import", async (id, kind) => {
    if (!["gguf", "image"].includes(kind)) throw new Error("That kind of file is not supported.");
    const choice = await dialog.showOpenDialog(
      kind === "image"
        ? { title: "Choose a folder of picture files", properties: ["openDirectory"] }
        : {
            title: "Choose a chat file",
            properties: ["openFile"],
            filters: [{ name: "Chat files", extensions: ["gguf"] }],
          },
    );
    if (choice.canceled) return;
    const t = space.idle(id),
      model = importedModel(P, kind, choice.filePaths[0]);
    if (!space.data.imports.some((m) => m.id === model.id)) space.data.imports.push(model);
    t[kind === "image" ? "imageModel" : "chatModel"] = model.id;
    space.persist();
    space.drain();
  });
  handle("download", async (id) => {
    if (download || external.progress())
      throw new Error("Another download is running. Wait for it to finish, or pause it.");
    const controller = new AbortController();
    download = { controller, progress: { id, done: 0, total: 0 } };
    changed();
    try {
      await installChat(P, id, controller.signal, (progress) => {
        download.progress = { id, done: progress.doneBytes, total: progress.totalBytes };
        changed();
      });
      notify('download', { downloads: 'models' });
    } catch (e) {
      if (!controller.signal.aborted) notify('download-error', { downloads: 'models' });
      throw e;
    } finally {
      download = null;
      changed();
      space.drain();
    }
  });
  handle("pause-download", () => (download ? download.controller.abort() : external.pause()));
  async function otherApps() {
    const own = new Set([process.pid, ...app.getAppMetrics().map((p) => p.pid)]);
    return (await desktop({ operation: "apps" })).filter((a) => !own.has(a.pid));
  }
  handle("apps", otherApps);
  handle('computer-start', async id => {
    const t = space.accessThread(id);
    if (t.parentId || t.computer) throw new Error('Start the computer from its main chat.');
    const computer = await openComputer(id);
    space.accessThread(id);
    if (t.computer) return;
    const used = t.computerUsed;
    t.computer = { driver: 'agent', revision: randomUUID() };
    t.computerUsed = true;
    try { space.persistMany([t], [], () => space.artifacts.rememberPrivate(id, 'computers', computer.root)); }
    catch (error) { delete t.computer; t.computerUsed = used; await closeComputer(id); throw error; }
  });
  handle('computer-setup', async () => {
    const choice = await dialog.showSaveDialog({ title: 'Save Computer Setup File', defaultPath: 'Dockerfile' });
    if (!choice.canceled) await fs.promises.copyFile(path.join(__dirname, '../../computer/Dockerfile'), choice.filePath);
  });
  handle('computer-frame', async id => {
    const computer = await connected(id);
    const frame = await computer.browser({ op: 'frame' });
    return { ...frame, output: computer.output || '' };
  });
  handle('computer-control', async (id, driver, revision) => {
    const computer = await connected(id, null, revision), t = space.thread(id);
    if (driver === 'agent' && t.computer.driver === 'person' && computer.session) {
      await computer.browser({ op: 'invalidate' });
      if (t.computer?.revision !== revision) throw new Error('Computer control changed.');
    }
    space.computerDriver(id, driver);
    computer.epoch = randomUUID();
    computer.view = null;
  });
  handle('computer-input', async (id, revision, input) => (await connected(id, 'person', revision)).human(input));
  handle('computer-folder', async id => {
    const computer = await connected(id);
    const error = await shell.openPath(computer.files);
    if (error) throw new Error(error);
  });
  handle('computer-disconnect', async id => {
    const t = space.thread(id);
    if (t.parentId || !t.computer) throw new Error('No private computer connected.');
    if (LIVE.has(t.task?.status)) space.stop(id);
    delete t.computer;
    space.persist(t);
    await closeComputer(id);
  });
  handle("accessibility", () => desktop({ operation: "permission" }));
  // The permission guide. A fresh helper answers each status check, so a grant shows up without a restart.
  handle("accessibility-status", async (front) => {
    if (process.platform !== "darwin") return { needed: false, trusted: true };
    const { trusted } = await desktop({ operation: "access-status" });
    if (trusted && front === true) app.focus({ steal: true });
    return {
      needed: true,
      trusted: trusted === true,
      appName: app.isPackaged ? "Abliterato" : "Electron",
      macos: parseInt(process.getSystemVersion(), 10) || 0,
      movable: app.isPackaged && !app.isInApplicationsFolder(),
    };
  });
  handle("accessibility-open", async () => {
    if (process.platform !== "darwin") return;
    await desktop({ operation: "permission" }).catch(() => {}); // lists the app in System Settings
    for (const pane of ["com.apple.settings.PrivacySecurity.extension", "com.apple.preference.security"]) {
      try {
        await shell.openExternal(`x-apple.systempreferences:${pane}?Privacy_Accessibility`);
        return;
      } catch {
        /* Try the older address, then the app itself. */
      }
    }
    await shell.openPath("/System/Applications/System Settings.app");
  });
  handle("accessibility-reveal", () => {
    shell.showItemInFolder(
      process.platform === "darwin" ? path.resolve(process.execPath, "../../..") : process.execPath,
    );
  });
  handle("accessibility-move", () => app.moveToApplicationsFolder());
  handle("relaunch", () => {
    if (process.env.ABIMG_DEV) return app.exit(75); // the dev watcher starts it again
    app.relaunch();
    app.quit();
  });
  handle("app", async (id, pid) => {
    if (!pid) {
      space.stop(id);
      grants.delete(id);
      changed();
      return;
    }
    const apps = await otherApps(),
      chosen = apps.find((a) => a.pid === pid);
    const t = space.accessThread(id);
    if (!chosen) throw new Error("Choose another running app.");
    grants.set(id, chosen);
    if (t.task?.goalBlocked) space.resume(id);
    changed();
  });
  if (space.data.background) backgroundChanged(true);
  const timer = setInterval(() => space.tick(), 15000);
  timer.unref();
  return {
    space,
    galleryImage(id, fileId) {
      const source = gallerySource(id, fileId);
      if (source.item.kind !== 'image') throw new Error('Choose a picture in this chat.');
      return source;
    },
    setBackground,
    mayGoOnline,
    network: async () => ({ vpnOnly: !!space.data.vpnOnly, vpn: await vpnActive() }),
    setVpnOnly(on) {
      space.data.vpnOnly = on === true;
      space.persist();
    },
    downloading: () => !!download,
    hasWork: () => !!download || space.data.threads.some((t) => LIVE.has(t.task?.status)),
    close() {
      clearInterval(timer);
      if (streamTimer) clearTimeout(streamTimer);
      pendingStream = null;
      download?.controller.abort();
      space.close();
      for (const id of computers.keys()) void closeComputer(id).catch(error => log('computer', error.message));
    },
    imageProgress(id, done, total) {
      const t = space.data.threads.find((t) => t.task?.id === id);
      if (t && LIVE.has(t.task.status) && t.task.inFlight?.kind === 'tool') {
        const imageProgress = { done, total };
        const activity = `Drawing · step ${done} of ${total}`;
        t.task.inFlight.imageProgress = imageProgress;
        t.task.activity = activity;
        send({ type: "workspace-progress", id: t.id, task: id, activity, imageProgress });
      }
    },
  };
}
module.exports = { registerWorkspace };
