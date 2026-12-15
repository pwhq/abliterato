// In-memory implementation of the renderer's preload API. No IPC, persistence, file reads or inference.
import { toast as notice } from "../../app/src/renderer/toast.js";
import chatCatalog from "../../app/src/workspace/catalog.json";
import { routine as makeRoutine } from "../../app/src/workspace/routines.js";
import { handoff } from "../src/site/handoff";
const listeners = new Set();
const emit = (type, data = {}) => {
  for (const listener of listeners) {
    listener({ type, ...data });
  }
};
const changed = () => emit("workspace-changed");
const prefs = new Map();
const chats = new Map();
const runs = [];
const pictures = new Map();
const pending = new Map();
let sequence = 0;
const id = () => `sample-${++sequence}`;
const checklist = handoff.checklist.map((item) => `- ${item}`).join("\n");
const checklistText = `Friday checklist\n\n${checklist}`;
const draftGoal = "Draft the checklist in chat.";
const saveGoal = `Save the checklist to ${handoff.filename}.`;
const draftStep = "Draft this checklist:";
const models = {
  chat: chatCatalog.map(({ id, name }) => ({ id, name, fits: true, ready: true })),
  image: [
    { id: "qwen", name: "Standard" },
    { id: "omni", name: "Uncensored" },
  ],
};
const samples = {
  blue: {
    name: "blue-teapot",
    url: "/demo-samples/blue-teapot.jpg",
    description: "A blue ceramic teapot in soft daylight",
  },
  red: { name: "red-teapot", url: "/demo-samples/red-teapot.jpg", description: "The edited red ceramic teapot" },
  lighthouse: { name: "lighthouse", url: "/gallery/lighthouse.jpg", description: "A lighthouse at dusk" },
  portrait: { name: "portrait", url: "/edit/before.jpg", description: "A portrait by a window" },
  glasses: { name: "portrait-with-glasses", url: "/edit/after.jpg", description: "The same portrait with glasses" },
};
function makeChat(title = "New chat") {
  const thread = {
    id: id(),
    title,
    messages: [],
    attachments: [],
    task: null,
    folder: null,
    app: null,
    routine: null,
    chatMode: "chat",
    chatModel: "auto",
    imageModel: "qwen",
    quality: "fast",
    note: handoff.notes,
  };
  chats.set(thread.id, thread);
  return thread;
}
function chat(key) {
  const thread = chats.get(key);
  if (!thread) {
    throw new Error("Choose an existing chat.");
  }
  return thread;
}
function append(thread, role, text, fields) {
  const message = { id: id(), time: Date.now(), role, text, ...fields };
  thread.messages.push(message);
  return message;
}
function fileAction(thread, name, text, decision, args = {}) {
  return append(thread, decision === "declined" ? "status" : "action", text, {
    tool: name,
    call: { name, arguments: { path: handoff.filename, ...args } },
    decision,
  });
}
function imageRun(sample, prompt, quality = "fast", source, count = 1, dir = id()) {
  const files = Array.from({ length: count }, (_, i) => {
    const name = `${sample.name}${count > 1 ? "-" + (i + 1) : ""}.png`;
    const file = {
      id: id(),
      kind: "image",
      name,
      path: `${dir}/${name}`,
      description: sample.description,
      w: 512,
      h: 512,
      source,
    };
    pictures.set(file.path, { sample, file });
    return file;
  });
  runs.unshift({
    id: dir,
    dir,
    kind: source ? "edit" : "generate",
    prompt,
    settings: { width: 512, height: 512, mode: quality },
    images: files,
    failures: [],
    created: new Date().toISOString(),
  });
  emit("runs-changed");
  return files;
}
function output(prompt, edit, source) {
  if (edit && (pictures.get(source)?.sample === samples.portrait || /glasses|portrait/i.test(prompt))) {
    return samples.glasses;
  }
  if (edit && /\bblue\b/i.test(prompt) && !/\bred\b/i.test(prompt)) {
    return samples.blue;
  }
  if (edit || /red teapot/i.test(prompt)) {
    return samples.red;
  }
  if (/lighthouse/i.test(prompt)) {
    return samples.lighthouse;
  }
  if (/portrait/i.test(prompt)) {
    return samples.portrait;
  }
  return samples.blue;
}
const example = makeChat("Teapot studies");
const fileExample = makeChat("Friday handoff");
fileExample.folder = handoff.folder;
append(fileExample, "user", handoff.request);
fileAction(fileExample, "read_file", handoff.notes);
append(
  fileExample,
  "assistant",
  `${checklistText}\n\nTo revise it before saving, turn on **Plan** and ask “Save the checklist.”`,
  { model: models.chat[0].name },
);
prefs.set("abliterato.chat", fileExample.id);
const prompt = "Draw a blue ceramic teapot on a white table in soft daylight.";
append(example, "user", prompt);
append(example, "assistant", "Here’s the blue teapot. Try asking “Make it red.”", {
  model: models.chat[0].name,
  files: imageRun(samples.blue, prompt),
});

let background = false;
function attach(thread, file) {
  if (!thread.attachments.some((other) => other.id === file.id)) {
    thread.attachments.push(file);
  }
  changed();
}
function chooseSample() {
  const dialog = document.createElement("dialog");
  dialog.className = "demo-assets";
  dialog.setAttribute("aria-labelledby", "sample-picker-title");
  const title = document.createElement("h2");
  title.id = "sample-picker-title";
  title.textContent = "Choose a sample file";
  dialog.append(title);
  return new Promise((resolve) => {
    let choice;
    for (const file of [
      ...runs.flatMap((r) => r.images).slice(0, 6),
      { id: "handoff", name: handoff.filename, kind: "text" },
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "work-button";
      if (file.kind === "image") {
        const img = document.createElement("img");
        img.alt = "";
        img.src = pictures.get(file.path).sample.url;
        button.append(img);
      }
      button.append(file.name);
      button.onclick = () => {
        choice = file;
        dialog.close();
      };
      dialog.append(button);
    }
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "work-button";
    cancel.textContent = "Cancel";
    cancel.onclick = () => dialog.close();
    dialog.append(cancel);
    dialog.onclose = () => {
      dialog.remove();
      resolve(choice);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
function cancel(thread) {
  clearTimeout(pending.get(thread.id)?.timer);
  pending.delete(thread.id);
  if (thread.task) {
    thread.task.status = "stopped";
    delete thread.task.review;
    finishPlan(thread, "stopped", "Stopped before the file was changed.");
  }
  changed();
}
function checkIdle(thread) {
  if (pending.has(thread.id) || thread.task?.status === "review") {
    throw new Error("Finish this step first.");
  }
}
function addPlan(thread, role, plan) {
  const last = thread.messages.findLast((message) => message.plan);
  return append(thread, role, plan.goal, { plan, revision: (last?.revision ?? 0) + 1 });
}
function latestDraft(thread, revision) {
  checkIdle(thread);
  const last = thread.messages.findLast((message) => message.plan);
  if (thread.chatMode !== "plan" || !last || revision !== last.id) {
    throw new Error("Open the latest plan in Plan mode.");
  }
  return last;
}
function checkSampleGoals(goals) {
  if (
    !goals.length ||
    new Set(goals).size !== goals.length ||
    goals.some((goal) => goal !== draftGoal && goal !== saveGoal)
  ) {
    throw new Error(`This sample supports two goals: “${draftGoal}” and “${saveGoal}” You can keep either or both.`);
  }
}
function reviewWrite(thread, after) {
  Object.assign(thread.task, {
    status: "review",
    activity: "Review the checklist",
    review: {
      name: "write_file",
      ticket: id(),
      label: `Write ${handoff.filename} in ${thread.folder}`,
      root: thread.folder,
      before: thread.note,
      after,
    },
  });
}
function finishPlan(thread, status, note) {
  if (!thread.task?.planId) {
    return;
  }
  const { planId, goalId } = thread.task;
  const revision = thread.messages.find((m) => m.id === planId);
  const { goalRun } = thread.messages.find((m) => m.id === goalId);
  Object.assign(revision.execution, { status, note });
  Object.assign(goalRun, { status, note });
}
function startPlan(thread, revision) {
  const item = latestDraft(thread, revision);
  if (item.execution) {
    throw new Error("This revision has already run. Edit it to start a new one.");
  }
  if (!thread.folder) {
    throw new Error("Choose the sample folder in Settings first.");
  }
  const { goal, goals, steps } = item.plan;
  checkSampleGoals(goals);
  // The browser can rehearse these two steps without a model. The checklist itself is editable.
  const [draft, save] = steps;
  const contents = draft?.startsWith(draftStep + "\n") && draft.slice(draftStep.length).trim();
  if (!contents || steps.length > 2 || (save && save !== saveGoal) || (goals.includes(saveGoal) && !save)) {
    throw new Error(
      `For this sample, keep the “${draftStep}” step and edit the list beneath it. Use “${saveGoal}” for the save step.`,
    );
  }
  thread.chatMode = "chat";
  const request = `Start plan revision ${item.revision}.`;
  append(thread, "user", request, { planStart: true });
  const task = (thread.task = { id: id(), planId: item.id, prompt: request, status: "working" });
  const items = goals.map((title) => ({ title, status: "open" }));
  const goalRun = { taskId: task.id, revision: 1, status: "working", items };
  task.goalId = append(thread, "status", "", { goalRun }).id;
  const text = `${goal}\n\n${contents}`;
  const result = append(thread, "assistant", text);
  const drafted = items.find((g) => g.title === draftGoal);
  if (drafted) {
    Object.assign(drafted, { status: "reached", evidence: result.id });
  }
  item.execution = { taskId: task.id, status: "running", completed: ["Checklist drafted in chat."] };
  if (goals.includes(saveGoal)) {
    reviewWrite(thread, text);
  } else {
    task.status = "done";
    finishPlan(thread, "done", "Checklist drafted in chat.");
  }
  changed();
}
function chatReply(thread, text, attached, source) {
  if (thread.folder && /checklist|walkthrough|summary|summarize|next steps/i.test(text)) {
    return thread.note === handoff.notes ? checklistText : thread.note;
  }
  if (thread.folder && /files?|folder|handoff|notes?/i.test(text)) {
    return `${thread.folder} contains ${handoff.filename}:\n${thread.note}`;
  }
  if (attached.length) {
    return `I can see ${attached.map((f) => f.name).join(", ")}. Ask about the handoff notes or describe a change to an attached picture.`;
  }
  if (source && /\b(describe|color|colour|teapot)\b/i.test(text)) {
    return `${pictures.get(source.path).sample.description}.`;
  }
  if (/\b(hello|hi|hey)\b/i.test(text)) {
    return "What would you like to work on? I can turn the handoff notes into a checklist or draft a change for you to review.";
  }
  return "Try “summarize the handoff notes” in Friday handoff, or open Teapot studies to make an image edit.";
}
function send(key, text, modeOrMentions) {
  const mode = typeof modeOrMentions === "string" ? modeOrMentions : "chat";
  const t = chat(key);
  text = String(text).trim();
  if (!text) {
    throw new Error("Enter a message first.");
  }
  checkIdle(t);
  const attached = t.attachments.splice(0);
  const source =
    attached.find((f) => f.kind === "image") ??
    t.messages
      .flatMap((m) => m.files || [])
      .filter((f) => f.kind === "image")
      .at(-1);
  append(t, "user", text, { files: attached });
  if (t.title === "New chat") {
    t.title = text.slice(0, 48);
  }
  if (t.chatMode === "plan") {
    t.task = null;
    if (t.folder && /handoff|checklist|walkthrough|save (it|this)/i.test(text)) {
      const save = /\b(save|write|update)\b/i.test(text);
      const list = t.note === handoff.notes ? checklist : t.note.split("\n\n").slice(1).join("\n\n");
      addPlan(t, "assistant", {
        goal: "Friday checklist",
        goals: save ? [draftGoal, saveGoal] : [draftGoal],
        steps: [`${draftStep}\n${list}`, ...(save ? [saveGoal] : [])],
        questions: "",
      });
    } else {
      append(t, "assistant", "To try a sample plan, open Friday handoff, turn on Plan and ask “Save the checklist.”");
    }
    changed();
    return;
  }
  const fileRequest = /\b(files?|notes?|caption|handoff|checklist|walkthrough)\b/i.test(text);
  const colorChange = !!source && /\b(make|turn|change|recolor)\b/i.test(text) && /\b(red|blue)\b/i.test(text);
  const edit =
    mode === "edit" ||
    (mode === "chat" &&
      !fileRequest &&
      (colorChange || /\b(edit|recolor|change|red instead|add glasses)\b/i.test(text)));
  const image =
    edit || mode === "create" || (!fileRequest && /\b(draw|generate|picture|image|illustrate|paint)\b/i.test(text));
  const writeNote = !image && t.folder && /\b(write|save|update|change)\b/i.test(text);
  const reply = image
    ? edit
      ? "Open **Media & Files** to compare the edit with the original."
      : "Here’s your sample picture. Select it for a closer look."
    : chatReply(t, text, attached, source);
  const task = (t.task = {
    id: id(),
    status: "working",
    prompt: text,
    activity: image ? "Preparing a sample image" : "Preparing a sample reply",
    ...(image ? { tool: edit ? "edit_image" : "create_image" } : { partial: "" }),
  });
  const advance = () => {
    if (image && (task.imageProgress?.done ?? 0) < 4) {
      const done = (task.imageProgress?.done ?? 0) + 1;
      task.imageProgress = { done, total: 4 };
      task.activity = `Drawing · step ${done} of 4`;
      emit("workspace-progress", {
        id: key,
        task: task.id,
        activity: task.activity,
        imageProgress: task.imageProgress,
      });
      pending.get(key).timer = setTimeout(advance, 120);
      return;
    }
    if (!image && !writeNote && task.partial.length < reply.length) {
      task.partial = reply.slice(0, task.partial.length + 14);
      task.activity = "Replying";
      emit("workspace-stream", { id: key, task: task.id, text: task.partial });
      pending.get(key).timer = setTimeout(advance, 55);
      return;
    }
    pending.delete(key);
    if (image && edit && !source) {
      task.status = "error";
      append(t, "status", "Attach a sample picture or open Teapot studies to edit one.");
    } else if (writeNote) {
      reviewWrite(t, t.note === handoff.notes ? checklistText : t.note);
    } else {
      const files = image
        ? imageRun(output(text, edit, source?.path), text, t.quality, edit ? source?.path : undefined)
        : [];
      append(t, "assistant", reply, {
        model: models.chat.find((m) => m.id === t.chatModel)?.name ?? models.chat[0].name,
        files,
      });
      task.status = "done";
    }
    changed();
  };
  pending.set(key, { advance, timer: setTimeout(advance, writeNote ? 650 : 180) });
  changed();
}

const workspace = {
  gallery(key) {
    const items = new Map();
    const t = chat(key);
    for (const m of [...t.messages].reverse()) {
      if (m.tool === "write_file" && m.decision === "approved" && !items.has("saved-handoff")) {
        items.set("saved-handoff", {
          id: "saved-handoff",
          name: handoff.filename,
          kind: "file",
          messageId: m.id,
          time: m.time,
          unavailable: t.folder ? undefined : "Reconnect the sample folder to use this file.",
        });
      }
      for (const file of m.files || []) {
        if (!items.has(file.id)) {
          items.set(file.id, { ...file, messageId: m.id, time: m.time, url: pictures.get(file.path)?.sample.url });
        }
      }
    }
    return [...items.values()];
  },
  "gallery-text": (key, fileId) => ({ text: fileId === "saved-handoff" ? chat(key).note : handoff.notes }),
  "gallery-reveal": () => notice("The desktop app shows the original file in its folder."),
  state(key) {
    const thread = chats.get(key) ?? chats.values().next().value;
    return structuredClone({
      thread,
      threads: [...chats.values()]
        .reverse()
        .map((t) => ({ id: t.id, title: t.title, state: t.task?.status, scheduled: !!t.routine })),
      models,
      platform: "demo",
      background,
    });
  },
  new() {
    const t = makeChat();
    changed();
    return t.id;
  },
  clone(key) {
    const t = makeChat();
    const source = structuredClone(chat(key));
    Object.assign(t, source, { id: t.id, title: `${source.title} copy`, task: null, routine: null });
    changed();
    return t.id;
  },
  later: () => notice("This sample chat answers one request at a time."),
  unlater() {},
  "send-later"() {},
  locate: () => notice("This is a sample chat. The desktop app shows the chat's folder on your computer."),
  remove(key) {
    const t = chat(key);
    cancel(t);
    chats.delete(key);
    const filesIn = (thread) =>
      [...thread.attachments, ...thread.messages.flatMap((m) => m.files || [])].map((f) => f.path);
    const removed = new Set(filesIn(t));
    const kept = new Set([...chats.values()].flatMap(filesIn));
    for (let i = runs.length - 1; i >= 0; i--) {
      const images = runs[i].images;
      if (images.some((f) => removed.has(f.path)) && !images.some((f) => kept.has(f.path))) {
        for (const file of images) {
          pictures.delete(file.path);
        }
        runs.splice(i, 1);
      }
    }
    if (!chats.size) {
      makeChat();
    }
    changed();
  },
  rename(key, title) {
    if (!title.trim()) {
      throw new Error("Enter a chat name.");
    }
    chat(key).title = title.trim().slice(0, 80);
    changed();
  },
  send,
  "set-mode"(key, mode) {
    const t = chat(key);
    checkIdle(t);
    t.chatMode = mode;
    changed();
  },
  "edit-plan"(key, revision, plan) {
    const t = chat(key);
    latestDraft(t, revision);
    if (!plan.goal.trim() || !plan.goals.length || !plan.steps.length) {
      throw new Error("Include a title, a goal and a step.");
    }
    addPlan(t, "user", plan);
    changed();
  },
  async "start-plan"(key, revision) {
    startPlan(chat(key), revision);
  },
  "edit-goals"(key, entryId, revision, goals) {
    const t = chat(key);
    const entry = t.messages.find((m) => m.id === entryId);
    if (t.task?.status !== "review" || entryId !== t.task.goalId || entry?.goalRun?.revision !== revision) {
      throw new Error("Open the latest goals to edit them.");
    }
    checkSampleGoals(goals);
    const draft = t.messages.findLast((m) => m.role === "assistant");
    const run = entry.goalRun;
    run.items = goals.map((title) =>
      title === draftGoal ? { title, status: "reached", evidence: draft.id } : { title, status: "open" },
    );
    run.revision++;
    if (!goals.includes(saveGoal)) {
      delete t.task.review;
      t.task.status = "done";
      finishPlan(t, "done", "The checklist was kept in chat.");
    }
    changed();
  },
  stop: (key) => cancel(chat(key)),
  pause(key) {
    const work = pending.get(key);
    if (work) {
      clearTimeout(work.timer);
      chat(key).task.status = "paused";
      changed();
    }
  },
  resume(key) {
    const work = pending.get(key);
    if (work && chat(key).task.status === "paused") {
      chat(key).task.status = "working";
      work.timer = setTimeout(work.advance, 180);
      changed();
    }
  },
  review(key, ticket, approve) {
    const t = chat(key);
    if (t.task?.status !== "review" || t.task.review.ticket !== ticket) {
      throw new Error("This review has ended.");
    }
    const { after } = t.task.review;
    if (approve) {
      t.note = after;
    }
    delete t.task.review;
    t.task.status = approve ? "done" : "stopped";
    const report = approve ? `Saved ${handoff.filename}.` : "Change declined.";
    fileAction(
      t,
      "write_file",
      approve ? "Wrote the reviewed contents." : "The file was left unchanged.",
      approve ? "approved" : "declined",
      { text: after },
    );
    if (t.task.planId) {
      if (approve) {
        const result = fileAction(t, "read_file", t.note);
        const { goalRun } = t.messages.find((m) => m.id === t.task.goalId);
        Object.assign(
          goalRun.items.find((g) => g.title === saveGoal),
          { status: "reached", evidence: result.id },
        );
        t.messages.find((m) => m.id === t.task.planId).execution.completed.push(report);
      }
      finishPlan(t, t.task.status, report);
    }
    append(t, "assistant", report);
    changed();
  },
  models(key, chatModel, imageModel, quality) {
    Object.assign(chat(key), { chatModel, imageModel, quality });
    changed();
  },
  folder(key, clear) {
    const t = chat(key);
    checkIdle(t);
    t.folder = clear ? null : handoff.folder;
    changed();
  },
  async attach(key) {
    const file = await chooseSample();
    if (file) {
      attach(chat(key), file);
    }
  },
  drop(key) {
    attach(chat(key), { id: "handoff", name: handoff.filename, kind: "text" });
    notice(`Using ${handoff.filename} from the sample folder. Your files were not read.`);
  },
  detach(key, fileId) {
    const t = chat(key);
    t.attachments = t.attachments.filter((f) => f.id !== fileId);
    changed();
  },
  "use-image"(key, fileId) {
    const t = chat(key);
    const file = t.messages.flatMap((m) => m.files || []).find((f) => f.id === fileId);
    if (!file) {
      throw new Error("Choose a picture in this chat.");
    }
    attach(t, file);
  },
  apps: () => [{ pid: 1, name: "Sample text editor" }],
  app(key, pid) {
    chat(key).app = pid ? { pid: 1, name: "Sample text editor" } : null;
    changed();
  },
  accessibility: () => ({ trusted: false }),
  "accessibility-status": () => ({ needed: false, trusted: true }),
  import(key, kind) {
    const list = kind === "image" ? models.image : models.chat;
    const modelId = `sample-${kind}`;
    if (!list.some((m) => m.id === modelId)) {
      list.push({ id: modelId, name: "Imported sample model", ready: true, fits: true });
    }
    chat(key)[kind === "image" ? "imageModel" : "chatModel"] = modelId;
    changed();
  },
  background(value) {
    background = value;
    changed();
    notice("This setting lasts only while the demo is open.");
  },
  routine(key, cadence, text, mode, first) {
    chat(key).routine = cadence ? makeRoutine(cadence, text, mode, first) : null;
    changed();
    notice("Sample schedule updated. No background task will run.");
  },
};

const setupStatus = () => ({
  ready: true,
  runtime: "ready",
  models: "ready",
  home: "Sample workspace",
  present: { total: 0, bytes: 0 },
  preflight: { ok: true, checks: { platform: "Interactive demo", memGB: 32 }, blockers: [], warnings: [] },
  repos: [],
  hosts: [],
  reasons: [],
});
const diskNotice = () => notice("This is a sample library. The desktop app opens files on your computer.");
window.abimg = {
  preferences: {
    getItem: (k) => prefs.get(k) ?? null,
    setItem: (k, v) => prefs.set(k, v),
    removeItem: (k) => prefs.delete(k),
  },
  imageURL: (path) => pictures.get(path)?.sample.url || "",
  workspace,
  usage: () => ({
    memory: { used: 12 * 2 ** 30, total: 32 * 2 ** 30 },
    processor: 0.13,
    disk: { free: 267 * 2 ** 30, total: 512 * 2 ** 30 },
  }),
  info: () => ({ setupReady: true, portable: true, platform: "demo", trayLocation: "system tray" }),
  onEvent(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  setupStatus,
  onboarding: { status: () => ({ chatReady: true, stages: [], overall: {}, sources: [] }) },
  setupRun: () => ({ ok: true, status: setupStatus() }),
  setupCancel: () => true,
  setupOpenHome: diskNotice,
  reveal: diskNotice,
};
