// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { beforeEach, describe, expect, test, vi } from "vitest";
import Groups from "./src/Groups.vue";
import { examples, fresh, parse, parameters, unique } from "./src/groups";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
let raw = "";
beforeEach(() => {
  vi.clearAllMocks();
  raw = JSON.stringify(examples);
  vi.mocked(invoke).mockImplementation(async (name, args: any) => {
    if (name === "read_groups") return raw;
    if (args.previous !== raw) throw Error("配置冲突");
    return (raw = JSON.stringify(args.groups));
  });
});
async function screen(phase = "ready") {
  const w = mount(Groups, {
    props: {
      active: 7,
      targets: [
        {
          id: 7,
          title: "已有",
          path: "/home/demo",
          distro: "Ubuntu",
          done: false,
          status: { ...fresh(), phase },
        },
      ],
    },
    global: {
      stubs: { teleport: { template: "<section><slot /></section>" } },
    },
  });
  await flushPromises();
  return w;
}
describe("共享命令库", () => {
  test("新增、命令编辑、默认值、复制、上移、搜索和删除", async () => {
    const w = await screen();
    const click = async (title: string) => {
      await w.get('[title="' + title + '"]').trigger("click");
      await flushPromises();
    };
    const commit = async () => {
      await (
        w.find(".shade .actions button:last-child").exists()
          ? w.get(".shade .actions button:last-child")
          : w.findAll(".editor .outline").at(-1)!
      ).trigger("click");
      await flushPromises();
    };
    await click("新增");
    await w.get("[aria-label=组名]").setValue("测试");
    await w.get("textarea").setValue('echo "$BE_PARAM_name"');
    await w.get(".param-row input").setValue("demo");
    await commit();
    expect(parse(raw).at(-1)?.params).toEqual({ name: "demo" });
    await w.get(".search input").setValue("测试");
    await click("编辑");
    await w.get("textarea").setValue("echo hello");
    await commit();
    expect(parse(raw).at(-1)?.params).toBeUndefined();
    await click("复制");
    await commit();
    expect(parse(raw).at(-1)?.name).toBe("测试 (2)");
    await click("上移");
    expect(parse(raw)[2].name).toBe("测试");
    await click("删除");
    await commit();
    expect(parse(raw).length).toBe(4);
  });
  test("同名导入保留原文；导出仅包含所选组", async () => {
    const w = await screen();
    await w
      .findAll("button")
      .find((b) => b.text() === "导入")!
      .trigger("click");
    const file = w.get("input[type=file]");
    Object.defineProperty(file.element, "files", {
      value: [{ text: async () => JSON.stringify([examples[0]]) }],
    });
    await file.trigger("change");
    await flushPromises();
    expect(w.get(".choice select").element.value).toBe("skip");
    await w.get(".choice select").setValue("copy");
    await w.get(".actions .primary").trigger("click");
    await flushPromises();
    const copy = parse(raw).at(-1)!;
    expect(copy.name).toBe("环境检查 (2)");
    await w.get(".entry input").setValue(true);
    await w
      .findAll("button")
      .find((x) => x.text().includes("导出"))!
      .trigger("click");
    expect(JSON.parse(w.get(".transfer pre").text()).groups).toEqual([
      examples[0],
    ]);
  });
  test("批次按选择顺序共享参数，明确指定忙碌终端排队", async () => {
    raw = JSON.stringify(
      examples.map((e) => ({ ...e, commands: ['echo "$BE_PARAM_a"'] })),
    );
    const w = await screen("busy");
    const checks = w.findAll(".entry input");
    await checks[1].setValue(true);
    await checks[0].setValue(true);
    await w.get(".primary").trigger("click");
    expect(w.findAll(".binding input")).toHaveLength(1);
    await w.get(".binding input").setValue("中文");
    await w.get(".actions .primary").trigger("click");
    const [job, id, queue] = w.emitted("launch")![0] as any[];
    expect([job.bindings[0].a, id, queue, job.groups[0].name]).toEqual([
      "中文",
      7,
      true,
      examples[1].name,
    ]);
  });
  test("校验旧格式与数字参数别名", () => {
    expect(() => parse("[{}]")).toThrow();
    expect(() => parse(JSON.stringify([...examples, examples[0]]))).toThrow();
    expect(unique(examples[0].name, examples)).toContain("(2)");
    expect(
      parameters([{ ...examples[0], commands: ['PORT="$BE_PARAM_1"'] }])[0]
        .label,
    ).toContain("PORT");
  });
});

import App from "./src/App.vue";
import Preview from "./src/Preview.vue";
const closeListener = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: closeListener }),
}));
vi.mock("./src/TerminalPane.vue", () => ({
  default: { template: "<div class='terminal-stub'/>" },
}));
test("真实标签容器保留独立草稿、折叠状态和终端", async () => {
  const w = mount(App, { attachTo: document.body });
  await flushPromises();
  await w.get("[title=编辑]").trigger("click");
  await flushPromises();
  expect(w.get("#pages").isVisible()).toBe(true);
  await w.get("textarea").setValue("echo draft $BE_PARAM_sample");
  await flushPromises();
  expect(w.get(".param-row label").text()).toBe("sample");
  await w.get(".editor .page-head button:last-child").trigger("click");
  await w.get(".editor button.strip").trigger("click");
  await w.get(".tabs button").trigger("click");
  expect(w.get(".terminal-stub").isVisible()).toBe(true);
  await w.findAll(".entry .name")[1].trigger("click");
  expect(w.findAll(".page-tab")).toHaveLength(2);
  await w.get(".page-tab button").trigger("click");
  expect((w.get("textarea").element as HTMLTextAreaElement).value).toBe(
    "echo draft $BE_PARAM_sample",
  );
  expect(w.get(".side").isVisible()).toBe(false);
  expect(w.get(".defaults").isVisible()).toBe(false);
  await w.get("[title=关闭标签]").trigger("click");
  expect(w.get(".shade").text()).toContain("保存并关闭");
  await w.get(".shade .bad").trigger("click");
  expect(w.findAll(".page-tab")).toHaveLength(1);
  w.unmount();
});
function preview() {
  return mount(Preview, {
    attachTo: document.body,
    props: {
      groups: examples.map((g, i) => ({
        ...g,
        commands: ["echo $BE_PARAM_port", "echo $BE_PARAM_skip"],
        disabled: [1],
        params: { port: i === 1 ? "3000" : "8000" },
      })),
      targets: [],
      trial: false,
    },
  });
}
test("悬停和展开、拆分 A/B/A、重排、重复和合并", async () => {
  const w = preview();
  expect(w.findAll(".binding")).toHaveLength(1);
  expect(w.get(".token").attributes("title")).toContain("默认值：8000");
  await w.get(".token").trigger("click");
  await flushPromises();
  expect(document.activeElement).toBe(w.get(".binding input").element);
  await w
    .findAll(".binding button")
    .filter((b) => b.text() === "拆分")[1]
    .trigger("click");
  await w.get(".page-head button:last-child").trigger("click");
  expect(w.findAll(".token").map((t) => t.text())).toEqual([
    "8000",
    "3000",
    "8000",
  ]);
  await w.get(".actions .primary").trigger("click");
  expect(
    (w.emitted("launch")![0][0] as any).bindings.map((b: any) => b.port),
  ).toEqual(["8000", "3000", "8000"]);
  await w.get(".binding input").setValue("9000");
  await w.get("[title=下移实例]").trigger("click");
  expect(w.findAll(".token").map((t) => t.text())).toEqual([
    "3000",
    "9000",
    "9000",
  ]);
  await w.get("[title=重复加入]").trigger("click");
  expect(w.findAll("article")).toHaveLength(4);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await w
    .findAll("button")
    .find((b) => b.text() === "重新合并")!
    .trigger("click");
  expect(w.findAll(".binding")).toHaveLength(1);
  w.unmount();
});
test("无效整数阻止提交，取消不执行", async () => {
  const w = mount(Preview, {
    props: {
      groups: [
        { ...examples[0], commands: ["echo $BE_PARAM_a"], integers: ["a"] },
      ],
      targets: [],
      trial: false,
    },
  });
  await w.get(".binding input").setValue("1.5");
  await w.get(".actions .primary").trigger("click");
  expect(w.text()).toContain("请输入整数");
  await w.get(".actions .outline").trigger("click");
  expect(w.emitted("launch")).toBeUndefined();
});

test("试运行只使用草稿，禁用项不收集参数；取消回到编辑器", async () => {
  const w = await screen();
  await w.get("[title=编辑]").trigger("click");
  await w.get("textarea").setValue("echo $BE_PARAM_skip");
  await w.get(".line input[type=checkbox]").setValue(false);
  await w.get(".editor .primary").trigger("click");
  expect(w.findAll(".binding")).toHaveLength(0);
  expect(w.findAll(".cmd")).toHaveLength(2);
  await w.get(".preview .actions .outline").trigger("click");
  expect(w.vm.activePage).toBe(1);
  expect(parse(raw)[0].commands[0]).toBe("pwd");
  await w.get(".editor .outline").trigger("click");
  await flushPromises();
  expect(parse(raw)[0].disabled).toEqual([0]);
});

import Tasks from "./src/Tasks.vue";
test("选择序号与取消后的补位一致", async () => {
  const w = await screen();
  const choices = w.findAll(".pick input");
  await choices[2].setValue(true);
  await choices[0].setValue(true);
  await choices[1].setValue(true);
  expect(w.findAll(".pick span").map((x) => x.text())).toEqual(["2", "3", "1"]);
  await choices[0].setValue(false);
  expect(w.findAll(".pick span").map((x) => x.text())).toEqual(["", "2", "1"]);
});
test("预览拖放使用上下半区的间隙，绿线与落点一致", async () => {
  const w = preview();
  const list = w.get(".line-list");
  Object.defineProperty(list.element, "scrollHeight", { value: 150 });
  function rects() {
    w.findAll(".drop-row").forEach((row, i) =>
      vi.spyOn(row.element, "getBoundingClientRect").mockReturnValue({
        top: 50 * i,
        bottom: 50 * i + 50,
        height: 50,
      } as DOMRect),
    );
  }
  rects();
  const drag = async (i: number, y: number) => {
    await w.findAll("[draggable=true]")[i].trigger("dragstart");
    await list.trigger("dragover", { clientY: y });
    expect(w.get(".insert-line").attributes("style")).toContain("100px");
    await list.trigger("drop", { clientY: y });
    expect(w.find(".insert-line").exists()).toBe(false);
  };
  await drag(0, 93);
  expect(w.findAll("article")[1].text()).toContain(examples[0].name);
  rects();
  await w.findAll("[draggable=true]")[2].trigger("dragstart");
  await list.trigger("dragover", { clientY: 12 });
  expect(w.get(".insert-line").attributes("style")).toContain("1px");
  await list.trigger("drop", { clientY: 12 });
  expect(w.findAll("article")[0].text()).toContain(examples[2].name);
  w.unmount();
});
test("活动任务与队列控制使用当前终端 ID 和批次 ID", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  const info = {
    id: 42,
    total: 7,
    groups: [
      { name: "准备", count: 3 },
      { name: "训练", count: 2 },
      { name: "报告", count: 2 },
    ],
  };
  const w = mount(Tasks, {
    props: {
      id: 7,
      status: {
        ...fresh(),
        phase: "running",
        waiting: 2,
        queue: [
          { ...info, id: 43 },
          { ...info, id: 44 },
        ],
        task: {
          ...info,
          done: 4,
          attempt: 1,
          elapsed: 78,
          stepElapsed: 18,
          index: 1,
        },
      },
    },
  });
  expect(w.text()).toContain("57%");
  expect(w.text()).toContain("01:18");
  expect(w.findAll(".stage")[1].text()).toContain("1/2");
  await w.get(".controls button").trigger("click");
  expect(invoke).toHaveBeenLastCalledWith("terminal_event", {
    id: 7,
    event: { kind: "pause", id: 42 },
  });
  await w.get(".pending-item").trigger("contextmenu");
  await choose("移至队尾");
  expect(invoke).toHaveBeenLastCalledWith("terminal_event", {
    id: 7,
    event: { kind: "reorder", order: [44, 43] },
  });
  await w.get(".pending-item").trigger("contextmenu");
  const st = w.props("status");
  await w.setProps({ status: { ...st, queue: st.queue.slice(1) } });
  const calls = vi.mocked(invoke).mock.calls.length;
  await choose("移至队尾");
  expect(vi.mocked(invoke).mock.calls).toHaveLength(calls);
  await w.setProps({ status: st });
  await w.get(".pending-item .ellipsis").trigger("click");
  expect(invoke).toHaveBeenLastCalledWith("terminal_event", {
    id: 7,
    event: { kind: "inspect", id: 43 },
  });
  await w.get("[title=延后]").trigger("click");
  expect(invoke).toHaveBeenLastCalledWith("terminal_event", {
    id: 7,
    event: { kind: "reorder", order: [44, 43] },
  });
  await w.get("[title=取消排队]").trigger("click");
  expect(invoke).toHaveBeenLastCalledWith("terminal_event", {
    id: 7,
    event: { kind: "cancel", id: 43 },
  });
});
test("移出排队后重新预览选择新终端并保留拆分值", async () => {
  const w = await screen();
  w.vm.review({
    groups: examples.map((g) => ({ ...g, commands: ["echo $BE_PARAM_port"] })),
    bindings: [{ port: "8000" }, { port: "3000" }, { port: "8000" }],
  });
  await flushPromises();
  expect(w.emitted("launch")).toBeUndefined();
  await w.get(".preview .actions .primary").trigger("click");
  const [job, id] = w.emitted("launch")![0] as any[];
  expect(id).toBe(0);
  expect(job.bindings.map((p: any) => p.port)).toEqual([
    "8000",
    "3000",
    "8000",
  ]);
});

test("历史页失败定位、查找输出和重新执行必须经过预览", async () => {
  const job = {
    groups: [
      {
        ...examples[0],
        name: "已删除的旧组",
        commands: ["echo $BE_PARAM_ver", "false", "echo skip"],
      },
    ],
    bindings: [{ ver: "example-19" }],
  };
  const data = {
    id: "100-3",
    terminal: 3,
    start: Date.now(),
    ms: 300,
    cwd: "~/bash_test",
    result: "失败",
    message: "exit=1",
    done: 1,
    job,
    bytes: 88,
    attempts: [
      { step: 0, number: 1, result: "成功", path: "~", ms: 20, code: 0 },
      { step: 1, number: 1, result: "失败", path: "~", ms: 280, code: 1 },
    ],
    output: ["example-19", "failure-line"],
  };
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "read_groups") return raw;
    if (name === "history_list")
      return { records: [data], folder: "logs/desktop", skipped: 0 };
    if (name === "history_detail") return data;
    throw Error("未确认任务不应直接执行");
  });
  const w = mount(App, { attachTo: document.body });
  await flushPromises();
  await w
    .findAll("button")
    .find((b) => b.text().includes("执行历史与日志"))!
    .trigger("click");
  await flushPromises();
  expect(w.get("#past").isVisible()).toBe(true);
  expect(w.get(".log-text").text()).toContain("failure-line");
  expect(w.get(".trail").text()).toContain("未执行");
  await w.get(".hist-controls input").setValue("example-19");
  expect(w.get(".log-text mark").text()).toBe("example-19");
  await w.get(".past-item").trigger("contextmenu");
  await choose("查看执行详情");
  await w.get(".trail button").trigger("contextmenu");
  await choose("定位输出");
  expect(w.get(".compare").text()).toContain("echo example-19");
  await w.get("#past input").setValue("不匹配");
  expect(w.find(".past-item").exists()).toBe(false);
  await w.get("#past input").setValue("example-19");
  await flushPromises();
  await w.get(".history .primary").trigger("click");
  expect(w.findAll(".rerun .choices button")).toHaveLength(5);
  expect(w.get(".rerun button:disabled").text()).toContain("按当前配置");
  expect(
    w.get(".rerun button:disabled").element.parentElement?.dataset.reason,
  ).toContain("缺少");
  await w.get(".rerun .choices button").trigger("click");
  expect(w.get(".preview").isVisible()).toBe(true);
  expect((w.get(".binding input").element as HTMLInputElement).value).toBe(
    "example-19",
  );
  expect(w.get(".preview").text()).toContain("历史快照");
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([method]) => method === "terminal_event"),
  ).toBe(false);
  w.unmount();
});
test("预览支持关闭历史并自动排除常见敏感字段", async () => {
  const w = preview();
  await w.get(".recording input").setValue(false);
  await w.get(".actions .primary").trigger("click");
  expect((w.emitted("launch")![0][0] as any).record).toBe(false);
  w.unmount();
  const sensitive = mount(Preview, {
    props: {
      groups: [{ ...examples[0], commands: ["echo $BE_PARAM_password"] }],
      targets: [],
      trial: false,
    },
  });
  expect(sensitive.text()).toContain("本批不保存");
  expect(sensitive.find(".recording input").exists()).toBe(false);
});

import { prefs, read, defaults, apply } from "./src/preferences";
test("设置独立标签、校验、跨分类应用、恢复默认与持久化", async () => {
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w
      .findAll("button")
      .find((b) => b.text().includes("软件设置"))!
      .trigger("click");
    await flushPromises();
    expect(w.get("#prefs").isVisible()).toBe(true);
    await w.get("[aria-label=新终端起始目录]").setValue("relative");
    await w.get(".options .primary").trigger("click");
    expect(prefs.cwd).toBe("~");
    await w.get(".options .actions .outline").trigger("click");
    await w.get("#prefs input").setValue("高对比度");
    await w.get("[aria-label=高对比度]").setValue(true);
    await w.get("#prefs input").setValue("字号");
    await w.get("[aria-label=终端字号]").setValue(19);
    expect(prefs.font).toBe(15);
    await w.get(".options .primary").trigger("click");
    expect(read().font).toBe(19);
    expect(document.documentElement.classList.contains("contrast")).toBe(true);
    await w.get(".options .page-head button").trigger("click");
    await w.get(".options .primary").trigger("click");
    expect(prefs.font).toBe(15);
    expect(prefs.contrast).toBe(true);
  } finally {
    apply(defaults);
    w.unmount();
  }
});

import { pack, plan, merge, unpack } from "./src/transfer";
test("同名和 ID 冲突、重命名、覆盖和重复文件保护", () => {
  const local = { ...examples[0], id: "local" };
  const list = plan([local], [{ ...local, name: "新版", timeout: 25 }], "开发");
  expect(list[0].reason).toBe("同 ID");
  const pair = merge([local], list);
  expect(pair[1].folder).toBe("开发");
  expect(pair[1].id).not.toBe("local");
  list[0].action = "replace";
  const [replacement] = merge([local], list);
  expect(replacement.id).toBe("local");
  expect(replacement.timeout).toBe(25);
  expect(local.timeout).toBe(60);
  expect(() => unpack('{"version":3,"groups":[]}')).toThrow();
  expect(() =>
    unpack(JSON.stringify([local, { ...local, name: "另一个" }])),
  ).toThrow();
  expect(() =>
    unpack(JSON.stringify([{ ...local, folder: "../x" }])),
  ).toThrow();
});
test("分享与个人迁移、敏感值过滤和版本降级", () => {
  const g = {
    ...examples[0],
    folder: "项目/运行",
    commands: ["echo $BE_PARAM_port"],
    params: { port: "3000" },
  };
  expect(
    unpack(JSON.stringify(pack([g], false, true, true, false)))[0].params,
  ).toBeUndefined();
  expect(unpack(JSON.stringify(pack([g], true, true, true, false)))[0]).toEqual(
    g,
  );
  expect(
    JSON.stringify(
      pack(
        [
          {
            ...g,
            commands: ["echo $BE_PARAM_token"],
            params: { token: "secret-value" },
          },
        ],
        true,
        true,
        true,
        false,
      ),
    ),
  ).not.toContain("secret-value");
  expect(() =>
    pack([{ ...g, disabled: [0] }], true, false, false, true),
  ).toThrow();
  expect(pack([g], false, true, true, true)[0].folder).toBeUndefined();
});
test("多级目录、移动、重命名和删除保留命令", async () => {
  localStorage.removeItem("be.folders");
  const w = await screen();
  async function editFolder(title: string, value?: string) {
    await w.get('[title="' + title + '"]').trigger("click");
    if (value !== undefined)
      await w.get(".shade input,.shade select").setValue(value);
    await w.get(".shade .primary").trigger("click");
    await flushPromises();
  }
  await editFolder("新建文件夹", "开发/服务");
  await editFolder("移动到文件夹", "开发/服务");
  expect(parse(raw)[0].folder).toBe("开发/服务");
  await editFolder("重命名文件夹", "本地");
  expect(parse(raw)[0].folder).toBe("本地/服务");
  await editFolder("删除文件夹");
  expect(parse(raw)[0].folder).toBe("服务");
  expect(parse(raw)[0].commands).toEqual(examples[0].commands);
  localStorage.removeItem("be.folders");
});
test("恢复需确认并允许从损坏的 JSON 恢复", async () => {
  raw = "{";
  const backup = JSON.stringify([examples[1]]);
  vi.mocked(invoke).mockImplementation(async (method, args: any) => {
    if (method === "read_groups") return raw;
    if (method === "list_backups") return ["legacy"];
    if (method === "read_backup") return backup;
    expect(args.previous).toBe(raw);
    return (raw = JSON.stringify(args.groups));
  });
  const w = await screen();
  await w
    .findAll("button")
    .find((b) => b.text() === "恢复")!
    .trigger("click");
  await flushPromises();
  const ask = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  await w.get(".transfer .primary").trigger("click");
  expect(raw).toBe("{");
  await w.get(".transfer .primary").trigger("click");
  await flushPromises();
  expect(raw).toBe(backup);
  ask.mockRestore();
});

test("导出文件与预览一致，写入后关闭文件", async () => {
  const write = vi.fn(),
    close = vi.fn();
  vi.stubGlobal(
    "showSaveFilePicker",
    vi.fn(async () => ({
      name: "share.json",
      createWritable: async () => ({ write, close }),
    })),
  );
  try {
    const w = await screen();
    await w
      .findAll("button")
      .find((b) => b.text() === "导出")!
      .trigger("click");
    const text = w.get(".transfer pre").text();
    await w.get(".transfer .primary").trigger("click");
    await flushPromises();
    expect(write).toHaveBeenCalledWith(text);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("右键区分空白和组，旧目录在首次保存后迁移", async () => {
  localStorage.setItem("be.folders", JSON.stringify(["资料/空"]));
  const w = await screen();
  await w.get(".library").trigger("contextmenu");
  expect(w.get(".context-list").text()).toContain("展开全部");
  await w.get(".menu-back").trigger("keydown", { key: "Escape" });
  await w.get(".entry").trigger("contextmenu");
  expect(w.get(".context-list").text()).toContain("预览并运行");
  await w.get(".menu-back").trigger("keydown", { key: "Escape" });
  await w.get(".branch").trigger("contextmenu");
  await w
    .findAll("[role=menuitem]")
    .find((b) => b.text() === "新建子文件夹")!
    .trigger("click");
  await w.get(".shade input").setValue("资料/文档");
  await w.get(".shade .primary").trigger("click");
  await flushPromises();
  expect(JSON.parse(raw).folders).toEqual(
    expect.arrayContaining(["资料/空", "资料/文档"]),
  );
  expect(localStorage.getItem("be.folders")).toBeNull();
});
test("只有空目录也能导入并重新导出", async () => {
  raw = "[]";
  const w = await screen();
  const click = (s: string) =>
    w
      .findAll("button")
      .find((b) => b.text() === s)!
      .trigger("click");
  await click("导入");
  const file = w.get("input[type=file]");
  Object.defineProperty(file.element, "files", {
    value: [
      {
        text: async () =>
          JSON.stringify({ version: 2, groups: [], folders: ["开发/空"] }),
      },
    ],
  });
  await file.trigger("change");
  await flushPromises();
  await w.get(".actions .primary").trigger("click");
  await flushPromises();
  expect(JSON.parse(raw).folders).toContain("开发/空");
  await click("导出");
  expect(JSON.parse(w.get(".transfer pre").text()).folders).toContain(
    "开发/空",
  );
});

import Preferences from "./src/Preferences.vue";
test("清理默认关闭，限制改变后旧预览失效", async () => {
  expect(defaults.cleanup).toBe(false);
  expect(() => apply({ ...defaults, keepCount: 0 })).toThrow();
  expect(() => apply({ ...defaults, keepDays: 3651 })).toThrow();
  const w = mount(Preferences, { global: { stubs: { teleport: true } } });
  await w
    .findAll("button")
    .find((b) => b.text() === "数据与备份")!
    .trigger("click");
  vi.mocked(invoke).mockResolvedValueOnce(["1800000000000000000"]);
  await w.get(".cleanup button").trigger("click");
  await flushPromises();
  expect(w.get(".cleanup").text()).toContain("预计删除 1 份");
  await w.get(".pref-list input[type=number]").setValue(33);
  expect(w.find(".cleanup .bad").exists()).toBe(false);
});

test("CLI 已升级为 v2 时仍合并本机旧目录", async () => {
  localStorage.setItem("be.folders", JSON.stringify(["旧目录"]));
  raw = JSON.stringify({ version: 2, groups: [], folders: ["新目录"] });
  try {
    const w = await screen();
    expect(w.findAll(".branch")).toHaveLength(2);
  } finally {
    localStorage.removeItem("be.folders");
  }
});

import { layoutKey, arrange, readLayout } from "./src/layout";
async function choose(title: string) {
  const b = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".context-list button"),
  ).find((el) => el.textContent?.trim() === title);
  expect(b, title).toBeTruthy();
  b!.click();
  await flushPromises();
}
test("嵌套分屏按父区计算，拒绝非法布局", () => {
  const root = {
    axis: "x",
    ratio: 0.6,
    a: 1,
    b: { axis: "y", ratio: 0.25, a: 2, b: 3 },
  } as const;
  const out = arrange(root);
  expect(out.panels[3]).toEqual({
    left: "60%",
    width: "40%",
    top: "25%",
    height: "75%",
  });
  for (const bad of [
    { ...root, ratio: 1 },
    { ...root, a: 3 },
    { ...root, axis: "?" },
  ]) {
    expect(() => readLayout(JSON.stringify({ focus: 1, root: bad }))).toThrow();
  }
});
test("工作区调整、重命名、复制布局为新会话、关闭需确认", async () => {
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  localStorage.removeItem(layoutKey);
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w.get("[title=向右分屏]").trigger("click");
    const bar = w.get(".divider");
    Object.defineProperty(bar.element, "hasPointerCapture", {
      value: () => true,
    });
    vi.spyOn(
      w.get(".workspace").element,
      "getBoundingClientRect",
    ).mockReturnValue({ left: 0, width: 1000 } as DOMRect);
    bar.element.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 650, bubbles: true }),
    );
    await flushPromises();
    expect(bar.attributes("aria-valuenow")).toBe("65");
    await bar.trigger("dblclick");
    await bar.trigger("keydown", { key: "ArrowLeft" });
    expect(bar.attributes("aria-valuenow")).toBe("45");
    await bar.trigger("dblclick");
    expect(bar.attributes("aria-valuenow")).toBe("50");
    await bar.trigger("keydown", { key: "ArrowRight" });
    const action = async (title: string) => {
      await w.get(".tabs button").trigger("contextmenu");
      await choose(title);
    };
    await action("重命名工作区");
    expect(document.activeElement).toBe(w.get("[aria-label=新名称]").element);
    await w.get("[aria-label=新名称]").setValue("工作台");
    await w.get(".card").trigger("submit");
    expect(w.get(".tabs button").text()).toContain("工作台");
    await action("保存工作区布局");
    expect(JSON.parse(localStorage.getItem(layoutKey)!).root.ratio).toBe(0.55);
    await action("恢复布局到新工作区");
    expect(w.findAll(".terminal-stub")).toHaveLength(4);
    expect(w.get(".divider").attributes("aria-valuenow")).toBe("55");
    expect(w.get("footer").text()).toContain("当前终端 · 4");
    confirm.mockReturnValueOnce(false);
    await action("关闭工作区");
    expect(w.findAll(".terminal-stub")).toHaveLength(4);
    await action("关闭工作区");
    expect(w.findAll(".terminal-stub")).toHaveLength(2);
    expect(w.get("footer").text()).toContain("当前终端 · 4");
  } finally {
    w.unmount();
    localStorage.removeItem(layoutKey);
    alert.mockRestore();
    confirm.mockRestore();
  }
});
test("行菜单修改草稿，右键关闭保留未保存提示", async () => {
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w.get("[title=编辑]").trigger("click");
    await flushPromises();
    const count = w.findAll("textarea").length;
    await w.get(".line").trigger("contextmenu");
    await choose("复制命令");
    expect(w.findAll("textarea")).toHaveLength(count + 1);
    await w.get(".page-tab").trigger("contextmenu");
    await choose("关闭标签");
    expect(w.get(".shade").text()).toContain("保存并关闭");
  } finally {
    w.unmount();
  }
});
test("预览右键重复与移除只改变本批", async () => {
  const w = preview();
  try {
    await w.get("article").trigger("contextmenu");
    await choose("重复加入");
    expect(w.findAll("article")).toHaveLength(4);
    await w.get("article").trigger("contextmenu");
    await choose("移除实例");
    expect(w.findAll("article")).toHaveLength(3);
    expect(w.emitted("launch")).toBeUndefined();
  } finally {
    w.unmount();
  }
});

test("断开后重新连接仅替换当前窗格，保持分屏比例且不重放任务", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w.get("[title=向下分屏]").trigger("click");
    await w.get(".divider").trigger("keydown", { key: "ArrowUp" });

    const node = w.findAll(".terminal-stub")[1];
    const pane = w.findAllComponents(".terminal-stub")[1];
    expect(node.attributes("id")).toBe("2");
    pane.vm.$emit("update", "/tmp", "Ubuntu", true);
    await flushPromises();
    pane.vm.$emit("reconnect");
    await flushPromises();
    expect(w.findAll(".terminal-stub").map((p) => p.attributes("id"))).toEqual([
      "1",
      "3",
    ]);
    expect(w.get(".divider").attributes("aria-valuenow")).toBe("45");
    expect(w.findAll(".terminal-stub")[1].attributes("job")).toBeUndefined();
  } finally {
    w.unmount();
    confirm.mockRestore();
  }
});

test("收藏与过滤跨刷新保留，取消恢复", async () => {
  const w = await screen();
  await w.get("[title=收藏命令组]").trigger("click");
  await flushPromises();
  expect(parse(raw)[0].favorite).toBe(true);
  await w.get("[title=刷新文件]").trigger("click");
  await flushPromises();
  await w.get("[title=仅看收藏]").trigger("click");
  expect(w.findAll(".entry")).toHaveLength(1);
  await w.get("[title=取消收藏]").trigger("click");
  await flushPromises();
  expect(w.findAll(".entry")).toHaveLength(0);
  w.unmount();
});
test("编辑行输入框使用程序菜单，保留文本和行操作", async () => {
  const w = await screen();
  await w.get("[title=编辑]").trigger("click");
  await flushPromises();
  for (const sel of [".note", "textarea"]) {
    await w.get(sel).trigger("contextmenu");
    expect(w.get(".context-list").text()).toContain("全选文本");
    expect(w.get(".context-list").text()).toContain("复制命令");
    await w.get(".menu-back").trigger("keydown", { key: "Escape" });
  }
  w.unmount();
});
test("方案保留重复引用、拆分及顺序，不存输入；按 ID 更新，缺失阻止执行", async () => {
  raw = JSON.stringify(
    examples
      .slice(0, 2)
      .map((g) => ({ ...g, commands: ["echo $BE_PARAM_key"] })),
  );
  const w = await screen();
  for (const b of w.findAll(".entry input").reverse()) await b.setValue(true);
  await w
    .findAll("button")
    .find((b) => b.text().startsWith("预览并执行"))!
    .trigger("click");
  await w.get("[title=重复加入]").trigger("click");
  await w
    .findAll(".binding button")
    .find((b) => b.text() === "拆分")!
    .trigger("click");
  await w.get(".binding input").setValue("NO_SAVE_VALUE");
  await w.get("[title=保存方案]").trigger("click");
  await w.get("[aria-label=方案名称]").setValue("工作流");
  await w.get(".shade form").trigger("submit");
  await flushPromises();
  expect(raw).not.toContain("NO_SAVE_VALUE");
  const data = JSON.parse(raw);
  expect(data.schemes[0].steps.map((x: any) => x.id)).toEqual([
    data.groups[1].id,
    data.groups[1].id,
    data.groups[0].id,
  ]);
  data.groups[1].name = "改名";
  raw = JSON.stringify(data);
  w.unmount();
  const n = await screen();
  await n.get("[title=执行方案]").trigger("click");
  await n.get(".scheme-list .ellipsis").trigger("click");
  expect(n.findAll(".binding")).toHaveLength(2);
  expect(n.get("article").text()).toContain("改名");
  n.unmount();
  data.groups.pop();
  raw = JSON.stringify(data);
  const m = await screen();
  await m.get("[title=执行方案]").trigger("click");
  await m.get(".scheme-list .ellipsis").trigger("click");
  expect(m.find(".preview").exists()).toBe(false);
  expect(m.text()).toContain("已删除");
  m.unmount();
});
test("拖动多选到非焦点分屏只打开预览", async () => {
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w.get("[title=向右分屏]").trigger("click");
    const list = w.findAll(".entry input");
    await list[1].setValue(true);
    await list[0].setValue(true);
    const dataTransfer = {
      types: ["application/x-be-groups"],
      setData: vi.fn(),
    };
    await w.get(".entry").trigger("dragstart", { dataTransfer });
    await w.get(".terminal-stub").trigger("dragover", { dataTransfer });
    expect(w.get(".terminal-stub").classes()).toContain("drop-target");
    const pane = w.get(".terminal-stub");
    const child = document.createElement("span");
    pane.element.append(child);
    for (let i = 0; i < 10; i++)
      await pane.trigger("dragleave", { relatedTarget: child });
    expect(pane.classes()).toContain("drop-target");
    await pane.trigger("dragleave", { relatedTarget: document.body });
    expect(pane.classes()).not.toContain("drop-target");
    await pane.trigger("dragenter", { dataTransfer });
    await w.get(".terminal-stub").trigger("drop", { dataTransfer });
    await flushPromises();
    expect(w.get("[aria-label=目标终端]").element.value).toBe("1");
    expect(w.get("article").text()).toContain(examples[1].name);
    expect(w.findAll("article")).toHaveLength(2);
    expect(
      vi.mocked(invoke).mock.calls.some(([key]) => key === "terminal_event"),
    ).toBe(false);
  } finally {
    w.unmount();
  }
});

import { importSchemes } from "./src/transfer";
test("个人迁移保留收藏，导入副本重映射方案，跳过冲突时不指向错误组", () => {
  const g = { ...examples[0], favorite: true, id: "original" };
  const schemes = [{ name: "开发", steps: [{ id: g.id, split: [] }] }];
  const shared = pack([g], false, true, true, false, [], schemes);
  expect(JSON.stringify(shared)).not.toContain("favorite");
  expect(JSON.stringify(shared)).not.toContain("schemes");
  const data = pack([g], true, true, true, false, [], schemes);
  expect(data.schemes).toEqual(schemes);
  expect(data.groups[0].favorite).toBe(true);
  const local = [{ ...g, commands: ["echo old"] }];
  const rows = plan(local, [g]);
  const next = merge(local, rows);
  const result = importSchemes(schemes, schemes, rows, next);
  expect(result[1].name).toBe("开发 (2)");
  expect(result[1].steps[0].id).toBe(next[1].id);
  expect(next[1].id).not.toBe(g.id);
  rows[0].action = "skip";
  expect(importSchemes([], schemes, rows, local)).toEqual([]);
});

import { check } from "./src/controls";
import { keyProblem, chord } from "./src/shortcuts";
test("范围和下拉选择校验，敏感项不进入展示和历史", async () => {
  const g = {
    ...examples[0],
    commands: ["echo $BE_PARAM_x $BE_PARAM_y $BE_PARAM_z"],
    controls: {
      x: { kind: "secret" },
      y: { kind: "choice", options: ["dev", "prod"] },
      z: { kind: "decimal", min: 0, max: 1 },
    },
  };
  expect(() =>
    parse(JSON.stringify([{ ...g, params: { x: "bad" } }])),
  ).toThrow();
  expect(check({ kind: "file" }, "C:/file")).toBeTruthy();
  expect(check({ kind: "bool" }, "false")).toBe("");
  const w = mount(Preview, {
    props: { trial: false, targets: [], groups: [g] },
  });
  await w.get("input[type=password]").setValue("doNotShow");
  await w.get(".binding select").setValue("prod");
  await w.get("[data-id='0:z']").setValue("1.2");
  await w.get(".actions .primary").trigger("click");
  expect(w.emitted("launch")).toBeUndefined();
  expect(w.text()).toContain("最大值");
  await w.get("[data-id='0:z']").setValue("0.25");
  await w.get(".page-head button:last-child").trigger("click");
  expect(w.html()).not.toContain("doNotShow");
  await w.get(".actions .primary").trigger("click");
  expect(w.emitted("launch")![0][0]).toMatchObject({
    record: false,
    bindings: [{ x: "doNotShow", y: "prod", z: "0.25" }],
  });
  w.unmount();
});
test("方案管理改名、替换失效引用并重复组", async () => {
  raw = JSON.stringify({
    version: 2,
    groups: [{ ...examples[0], id: "one" }],
    folders: [],
    schemes: [{ name: "原方案", steps: [{ id: "lost", split: [] }] }],
  });
  const w = await screen();
  await w.get("[title=执行方案]").trigger("click");
  await w.get("[title=编辑方案]").trigger("click");
  expect(w.get(".manager .primary").attributes("disabled")).toBeDefined();
  await w.get(".scheme-row select").setValue("0");
  await w.get("[title=重复此组]").trigger("click");
  await w.get(".manager input").setValue("新方案");
  await w.get(".manager .primary").trigger("click");
  await flushPromises();
  expect(JSON.parse(raw).schemes).toEqual([
    {
      name: "新方案",
      steps: [
        { id: "one", split: [] },
        { id: "one", split: [] },
      ],
    },
  ]);
  w.unmount();
});
test("快捷键冲突、保留键和工作区操作", async () => {
  expect(keyProblem({ ...defaults, findGroup: defaults.newSpace })).toContain(
    "冲突",
  );
  expect(keyProblem({ ...defaults, findGroup: "Ctrl+Shift+C" })).toContain(
    "保留",
  );
  expect(
    chord(new KeyboardEvent("keydown", { code: "KeyC", ctrlKey: true })),
  ).toBe("");
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w
      .get("nav")
      .trigger("keydown", { code: "KeyT", ctrlKey: true, shiftKey: true });
    expect(w.findAll(".terminal-stub")).toHaveLength(2);
    await w
      .get("nav")
      .trigger("keydown", { code: "KeyS", ctrlKey: true, shiftKey: true });
    await flushPromises();
    await w
      .findAll("button")
      .find((b) => b.text() === "快捷键")!
      .trigger("click");
    await w
      .get(".shortcut")
      .trigger("keydown", { code: "KeyR", ctrlKey: true, shiftKey: true });
    expect(w.get(".options").text()).toContain("冲突");
    await w
      .get(".shortcut")
      .trigger("keydown", { code: "KeyY", ctrlKey: true, shiftKey: true });
    await w.get(".options .actions .primary").trigger("click");
    expect(read().newSpace).toBe("Ctrl+Shift+Y");
  } finally {
    apply({ ...defaults });
    w.unmount();
  }
});
test("编辑器可保存参数类型并清除敏感默认值", async () => {
  const w = await screen();
  await w.get("[title=新增]").trigger("click");
  await w.get("[aria-label=组名]").setValue("控件测试");
  await w.get("textarea").setValue("echo $BE_PARAM_a $BE_PARAM_b");
  await w.get(".param-row input").setValue("discard");
  await w.get(".param-row select").setValue("secret");
  await w.findAll(".param-row select")[1].setValue("bool");
  await w.findAll(".editor .outline").at(-1)!.trigger("click");
  await flushPromises();
  expect(parse(raw).at(-1)?.controls).toEqual({
    a: { kind: "secret" },
    b: { kind: "bool" },
  });
  expect(raw).not.toContain("discard");
  w.unmount();
});

test("WSL 文件选择器返回绝对路径，路径中空格保持不变", async () => {
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "wsl_list"
      ? [{ name: "Debian", running: true }]
      : {
          path: "/home/test",
          parent: "/home",
          entries: [{ name: "中文 a.txt", dir: false }],
          truncated: false,
        },
  );
  const g = {
    ...examples[0],
    commands: ["echo $BE_PARAM_path"],
    controls: { path: { kind: "file" } },
  };
  const w = mount(Preview, {
    props: { trial: false, targets: [], groups: [g] },
  });
  await flushPromises();
  await w.get("[aria-label=新终端发行版]").setValue("Debian");
  await w.get(".binding .outline").trigger("click");
  await flushPromises();
  expect(invoke).toHaveBeenCalledWith(
    "browse_wsl",
    expect.objectContaining({
      profile: expect.objectContaining({ distro: "Debian" }),
    }),
  );
  await w.get(".picker .scroll button").trigger("click");
  expect(w.get(".binding input").element.value).toBe("/home/test/中文 a.txt");
  w.unmount();
});
test("同名枚举取交集，类型冲突要求拆分", async () => {
  const group = { ...examples[0], commands: ["echo $BE_PARAM_env"] };
  const g = (options: string[]) => ({
    ...group,
    controls: { env: { kind: "choice", options } },
  });
  const w = mount(Preview, {
    props: {
      trial: false,
      targets: [],
      groups: [g(["test", "prod"]), g(["test", "debug"])],
    },
  });
  expect(w.findAll(".binding option").map((x) => x.text())).toEqual([
    "请选择",
    "test",
  ]);
  w.unmount();
  const mixed = mount(Preview, {
    props: { trial: false, targets: [], groups: [g(["test"]), group] },
  });
  expect(mixed.text()).toContain("类型冲突");
  mixed.unmount();
});

import { diffLines, subset, latestGroups } from "./src/history";
test("清空选择同时取消筛选隐藏组，不影响已开的预览", async () => {
  const w = await screen();
  const list = w.findAll(".entry input");
  await list[0].setValue(true);
  await list[1].setValue(true);
  await w
    .findAll("button")
    .find((b) => b.text().startsWith("预览并执行"))!
    .trigger("click");
  await w.get(".search input").setValue("不存在的项目");
  await w.get("[title=取消全部选择]").trigger("click");
  await w.get(".search input").setValue("");
  expect(w.findAll(".entry input").every((b) => !b.element.checked)).toBe(true);
  expect(w.findAll(".preview article")).toHaveLength(2);
  w.unmount();
});
test("差异对齐插入项，重跑裁剪绑定和校验，快照不变", () => {
  expect(diffLines(["a", "b"], ["a", "x", "b"])).toEqual([
    { left: "a", right: "a" },
    { right: "x" },
    { left: "b", right: "b" },
  ]);
  const g = {
    ...examples[0],
    id: "test",
    commands: ["echo $BE_PARAM_v", "false", "echo $BE_PARAM_p"],
    params: { v: "1", p: "ok" },
    integers: ["v"],
    controls: { p: { kind: "text" } },
  };
  const job = {
    groups: [examples[1], g, examples[2]],
    bindings: [{}, { v: "5", p: "hi" }, {}],
  };
  const next = subset(job, 1, 1, false, "55");
  expect(next.groups[0].commands).toEqual(["false", "echo $BE_PARAM_p"]);
  expect(next.bindings).toEqual([{ p: "hi" }, {}]);
  expect(next.groups[0].integers).toEqual([]);
  expect(next.parent).toBe("55");
  expect(parse(JSON.stringify(next.groups))).toHaveLength(2);
  const single = subset(job, 1, 1, true, "55");
  expect(single.groups).toHaveLength(1);
  expect(single.groups[0].commands).toEqual(["false"]);
  expect(single.bindings).toEqual([{}]);
  expect(g.commands).toHaveLength(3);
  expect(latestGroups(job, [{ ...g, name: "改名" }])[1]?.name).toBe("改名");
});
test("历史对比支持当前库和另一批次，从失败开始只打开预览", async () => {
  const g = {
    ...examples[0],
    commands: ["echo before", "false", "echo after"],
  };
  const data = {
    id: "1",
    job: { groups: [g], bindings: [{}] },
    start: 123,
    result: "失败",
    done: 1,
    ms: 30,
    attempts: [{ step: 1, code: 1, result: "失败", number: 1, ms: 20 }],
    output: ["failed"],
  };
  const other = {
    ...data,
    id: "2",
    result: "成功",
    done: 3,
    job: { groups: [{ ...g, commands: ["echo replaced"] }], bindings: [{}] },
  };
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "read_groups"
      ? raw
      : name === "history_list"
        ? { records: [data, other], skipped: 0 }
        : data,
  );
  const w = mount(App, { attachTo: document.body });
  try {
    const click = async (text: string) => {
      await w
        .findAll("button")
        .find((b) => b.text() === text)!
        .trigger("click");
      await flushPromises();
    };
    await flushPromises();
    await click("执行历史与日志");
    await click("差异对比");
    expect(w.get(".log-view").text()).toContain("当前命令库");
    await w.get("[aria-label=对比目标]").setValue("2");
    expect(w.get(".log-view").text()).toContain("echo replaced");
    await click("重新执行");
    await click("从失败命令重跑");
    expect(w.get(".preview").text()).toContain("echo after");
    expect(w.get(".preview").text()).not.toContain("echo before");
    expect(
      vi.mocked(invoke).mock.calls.some(([name]) => name === "terminal_event"),
    ).toBe(false);
  } finally {
    w.unmount();
  }
});
test("日志自动处理默认关闭，设置变化使预览失效", async () => {
  expect(defaults.autoArchive || defaults.autoCleanLogs).toBe(false);
  const w = mount(Preferences, { global: { stubs: { teleport: true } } });
  await w
    .findAll("button")
    .find((b) => b.text() === "历史与日志")!
    .trigger("click");
  await w.get("[aria-label=自动压缩归档]").setValue(true);
  vi.mocked(invoke).mockResolvedValueOnce([
    { id: "123", action: "归档", start: 123, bytes: 88 },
  ]);
  await w.get(".cleanup .outline").trigger("click");
  await flushPromises();
  expect(w.get(".cleanup").text()).toContain("归档 1 份");
  await w.get("[aria-label=归档前保留天数]").setValue(9);
  expect(w.find(".cleanup .bad").exists()).toBe(false);
  w.unmount();
});

test("升级时已自定义的搜索组合优先，其他设置不丢失", () => {
  const key = "bashexecutor.settings.v1",
    previous = localStorage.getItem(key);
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ newSpace: "Ctrl+Shift+G", font: 18 }),
    );
    const p = read();
    expect(p.newSpace).toBe("Ctrl+Shift+G");
    expect(p.searchTerminal).toBe("Ctrl+Shift+F");
    expect(p.findGroup).toBe("");
    expect(p.font).toBe(18);
  } finally {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  }
});

import { profile, validConfig } from "./src/profiles";
import Editor from "./src/Editor.vue";
test("交换历史默认键且不覆盖自定义或新版反向绑定", () => {
  const key = "bashexecutor.settings.v1",
    before = localStorage.getItem(key);
  try {
    const old = { searchTerminal: "Ctrl+Shift+G", findGroup: "Ctrl+Shift+F" };
    localStorage.setItem(key, JSON.stringify(old));
    expect(read()).toMatchObject({
      searchTerminal: "Ctrl+Shift+F",
      findGroup: "Ctrl+Shift+G",
    });
    localStorage.setItem(key, JSON.stringify({ ...old, searchV2: true }));
    expect(read()).toMatchObject(old);
    localStorage.setItem(
      key,
      JSON.stringify({ ...old, findGroup: "Ctrl+Alt+J" }),
    );
    expect(read().findGroup).toBe("Ctrl+Alt+J");
  } finally {
    if (before === null) localStorage.removeItem(key);
    else localStorage.setItem(key, before);
  }
});
test("发行版配置应用、起始目录校验和一次性启动隔离", async () => {
  vi.mocked(invoke).mockImplementation(async (n) =>
    n === "wsl_list"
      ? [
          { name: "Debian", running: false },
          { name: "Ubuntu", running: true },
        ]
      : raw,
  );
  const w = mount(App, { attachTo: document.body });
  const click = async (label: string) => {
    await w
      .findAll("button")
      .find((b) => b.text() === label)!
      .trigger("click");
    await flushPromises();
  };
  try {
    await flushPromises();
    await click("软件设置");
    await click("WSL 发行版");
    await w.get(".profiles select").setValue("Debian");
    await w.findAll(".profiles input")[0].setValue("alice");
    await w.findAll(".profiles input")[1].setValue("/work");
    await w.findAll(".profiles input")[2].setValue(true);
    await click("设为默认");
    await click("应用更改");
    const p = profile(read());
    expect(p).toEqual({
      distro: "Debian",
      user: "alice",
      cwd: "/work",
      clean: true,
    });
    expect(
      validConfig(JSON.stringify({ items: [{ ...p, cwd: "C:/bad" }] })),
    ).toBe(false);
    await w.get("[title=选择发行版启动]").trigger("click");
    await flushPromises();
    await w.get(".shade .profiles select").setValue("Ubuntu");
    await click("启动终端");
    expect(profile(read())).toEqual(p);
    expect(w.findAll(".terminal-stub")).toHaveLength(2);
  } finally {
    apply(defaults);
    w.unmount();
  }
});
test("布局模板保存混合发行版、重命名、恢复和删除", async () => {
  const key = "be.templates.v1";
  localStorage.removeItem(key);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(invoke).mockImplementation(async (n) =>
    n === "wsl_list" ? [{ name: "Debian", running: false }] : raw,
  );
  const w = mount(App, { attachTo: document.body });
  const click = async (label: string) => {
    await w
      .findAll(".shade button")
      .find((b) => b.text() === label)!
      .trigger("click");
    await flushPromises();
  };
  try {
    await flushPromises();
    await w.get("[title=选择发行版启动]").trigger("click");
    await flushPromises();
    await w.get(".shade .profiles select").setValue("Debian");
    await w.findAll(".shade select")[1].setValue("x");
    await click("启动终端");
    await w.get("[title=布局模板管理]").trigger("click");
    await w.get("[aria-label=模板名称]").setValue("A");
    await click("另存当前布局");
    await w.get("[aria-label=模板名称]").setValue("B");
    await click("重命名");
    const entry = JSON.parse(localStorage.getItem(key)!)[0];
    expect(entry.name).toBe("B");
    expect(readLayout(entry.raw).profiles.get(2)?.distro).toBe("Debian");
    expect(w.get(".diagram").text()).toContain("Debian");
    await click("恢复到新工作区");
    expect(w.findAll(".terminal-stub")).toHaveLength(4);
    await w.get("[title=布局模板管理]").trigger("click");
    await click("删除");
    expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(0);
  } finally {
    localStorage.removeItem(key);
    confirm.mockRestore();
    w.unmount();
  }
});
test("F7 逐行检查、修改清除提示、复制和移动保持文本", async () => {
  vi.mocked(invoke).mockResolvedValue(["", "unexpected then"]);
  const w = mount(Editor, {
    props: {
      group: { ...examples[0], commands: ["echo test", "if then"] },
      busy: false,
      error: "",
      closing: false,
    },
  });
  try {
    await w.get("textarea").trigger("keydown", { key: "F7" });
    await flushPromises();
    expect(w.get(".diagnostic").text()).toContain("第 2 条");
    expect(invoke).toHaveBeenCalledWith(
      "syntax_check",
      expect.objectContaining({ commands: ["echo test", "if then"] }),
    );
    await w.findAll("textarea")[1].setValue("true");
    expect(w.find(".diagnostic").exists()).toBe(false);
    await w.get("textarea").trigger("keydown", { ctrlKey: true, code: "KeyD" });
    await w
      .findAll("textarea")[1]
      .trigger("keydown", { altKey: true, key: "ArrowDown" });
    expect(w.findAll("textarea").map((t) => t.element.value)).toEqual([
      "echo test",
      "true",
      "echo test",
    ]);
  } finally {
    w.unmount();
  }
});

import { sessionKey, readSession } from "./src/layout";
test("标签拖动和键盘移动保持会话与焦点，关闭后恢复顺序、比例和当前区", async () => {
  localStorage.removeItem(sessionKey);
  apply({ ...defaults, restoreSpaces: true });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  let w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w.get("[title=向右分屏]").trigger("click");
    await w.get(".divider").trigger("keydown", { key: "ArrowLeft" });
    await w.get("[title=新工作区]").trigger("click");
    await w.get("[title=新工作区]").trigger("click");
    const nodes = w.findAll(".terminal-stub").map((n) => n.element);
    const tabs = () => w.findAll(".space-tab");
    const drag = (type: string, x: number) =>
      new MouseEvent(type, { clientX: x, cancelable: true, bubbles: true });
    vi.spyOn(tabs()[2].element, "getBoundingClientRect").mockReturnValue({
      left: 200,
      width: 100,
    } as DOMRect);
    tabs()[0].element.dispatchEvent(drag("dragstart", 0));
    tabs()[2].element.dispatchEvent(drag("dragover", 275));
    await flushPromises();
    expect(tabs()[2].classes()).toContain("after");
    tabs()[2].element.dispatchEvent(drag("drop", 275));
    await flushPromises();
    expect(tabs().map((b) => b.text())).toEqual([
      "工作区 2",
      "工作区 3",
      "工作区 1",
    ]);
    expect(w.get(".space-tab.active").text()).toBe("工作区 3");
    await tabs()[2].trigger("keydown", { altKey: true, key: "ArrowLeft" });
    expect(tabs().map((b) => b.text())).toEqual([
      "工作区 2",
      "工作区 1",
      "工作区 3",
    ]);
    w.findAll(".terminal-stub").forEach((n, i) =>
      expect(n.element).toBe(nodes[i]),
    );
    await tabs()[1].trigger("click");
    const event = { preventDefault: vi.fn() };
    const close = closeListener.mock.calls.at(-1)![0];
    confirm.mockReturnValueOnce(false);
    close(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(localStorage.getItem(sessionKey)).toBeNull();
    close(event);
    const raw = localStorage.getItem(sessionKey)!;
    expect(raw).not.toMatch(/commands|bindings|job|status|output/);
    expect(readSession(raw).active).toBe(1);
    w.unmount();
    w = mount(App, { attachTo: document.body });
    await flushPromises();
    expect(w.get(".space-tab.active").text()).toBe("工作区 1");
    expect(tabs().map((b) => b.text())).toEqual([
      "工作区 2",
      "工作区 1",
      "工作区 3",
    ]);
    expect(w.get(".divider").attributes("aria-valuenow")).toBe("45");
    expect(w.findAll(".terminal-stub")).toHaveLength(4);
    expect(w.findAll(".terminal-stub").every((b) => !b.attributes("job"))).toBe(
      true,
    );
    apply(defaults);
    await flushPromises();
    expect(localStorage.getItem(sessionKey)).toBeNull();
  } finally {
    confirm.mockRestore();
    w.unmount();
    localStorage.removeItem(sessionKey);
    apply(defaults);
  }
});
test("无效工作区快照在创建终端前整批拒绝，关闭默认终端时保持空白", async () => {
  const tab = JSON.stringify({
    root: 1,
    focus: 1,
    profiles: { 1: profile(defaults) },
  });
  expect(() =>
    readSession(JSON.stringify({ active: 1, tabs: [tab] })),
  ).toThrow();
  expect(() =>
    readSession(JSON.stringify({ active: 0, tabs: Array(13).fill(tab) })),
  ).toThrow();
  apply({ ...defaults, restoreSpaces: true, auto: false });
  localStorage.setItem(
    sessionKey,
    JSON.stringify({ active: 0, tabs: [tab, "{}"] }),
  );
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    expect(alert).toHaveBeenCalled();
    expect(w.findAll(".terminal-stub")).toHaveLength(0);
  } finally {
    w.unmount();
    alert.mockRestore();
    localStorage.removeItem(sessionKey);
    apply(defaults);
  }
});
function draftEditor() {
  return mount(Editor, {
    attachTo: document.body,
    props: {
      group: {
        ...examples[0],
        commands: ["echo $x $X", "echo $x", "pwd"],
        disabled: [1],
        notes: ["$x", "", ""],
      },
      busy: false,
      error: "",
      closing: false,
    },
  });
}
test("查找选中内容、前后定位、大小写和仅启用项，批量替换按字面量一步撤销", async () => {
  const w = draftEditor();
  try {
    const values = () => w.findAll("textarea").map((b) => b.element.value);
    const field = w.get("textarea");
    field.element.focus();
    field.element.setSelectionRange(5, 7);
    await field.trigger("keydown", { key: "h", ctrlKey: true });
    const search = w.get("[aria-label=查找命令]");
    expect(search.element.value).toBe("$x");
    expect(w.findAll("mark")).toHaveLength(3);
    await search.trigger("keydown", { key: "Enter", shiftKey: true });
    expect(w.findAll(".line")[1].find("mark.selected").exists()).toBe(true);
    await w.get("[title=区分大小写]").trigger("click");
    expect(w.findAll("mark")).toHaveLength(2);
    await w.get(".edit-find [type=checkbox]").setValue(true);
    expect(w.findAll("mark")).toHaveLength(1);
    await w.get(".edit-find [type=checkbox]").setValue(false);
    await w.get("[aria-label=替换内容]").setValue("$&");
    await w
      .findAll(".edit-find button")
      .find((b) => b.text() === "全部替换")!
      .trigger("click");
    expect(values()).toEqual(["echo $& $X", "echo $&", "pwd"]);
    expect(w.get(".note").element.value).toBe("$x");
    await field.trigger("keydown", { key: "z", ctrlKey: true });
    expect(values()).toEqual(["echo $x $X", "echo $x", "pwd"]);
    await field.trigger("keydown", { key: "z", ctrlKey: true, shiftKey: true });
    expect(values()[0]).toBe("echo $& $X");
    await w.get('[title^="撤销"]').trigger("click");
    await search.trigger("keydown", { key: "Escape" });
    expect(w.find(".edit-find").exists()).toBe(false);
    expect(field.element.selectionStart).toBe(5);
  } finally {
    w.unmount();
  }
});
test("单次替换跳过新文本、支持清空和重做分支隔离", async () => {
  const w = draftEditor();
  try {
    const field = w.get("textarea");
    await field.trigger("keydown", { key: "h", ctrlKey: true });
    await w.get("[aria-label=查找命令]").setValue("$x");
    const replacement = w.get("[aria-label=替换内容]");
    await replacement.setValue("$x$x");
    await replacement.trigger("keydown", { key: "Enter" });
    expect(field.element.value).toBe("echo $x$x $X");
    expect(w.get("mark.selected").text()).toBe("$X");
    await replacement.setValue("");
    await replacement.trigger("keydown", { key: "Enter" });
    expect(field.element.value).toBe("echo $x$x ");
    await field.trigger("keydown", { key: "z", ctrlKey: true });
    await field.setValue("echo changed");
    expect(w.get('[title^="重做"]').attributes("disabled")).toBeDefined();
    await w.get("[title=删除命令]").trigger("click");
    expect(w.findAll("textarea")).toHaveLength(2);
    await w.get('[title^="撤销"]').trigger("click");
    expect(w.get("textarea").element.value).toBe("echo changed");
    await w.get('[title^="重做"]').trigger("click");
    expect(w.findAll("textarea")).toHaveLength(2);
  } finally {
    w.unmount();
  }
});
test("草稿之间不共享撤销记录，参数与行顺序支持还原", async () => {
  const a = draftEditor(),
    b = draftEditor();
  try {
    await a.get("[title=下移命令]").trigger("click");
    expect(a.get("textarea").element.value).toBe("echo $x");
    await a.get("[aria-label=组名]").setValue("修改名称");
    await a.get('[title^="撤销"]').trigger("click");
    expect(a.get("[aria-label=组名]").element.value).toBe(examples[0].name);
    await a.get('[title^="撤销"]').trigger("click");
    expect(a.get("textarea").element.value).toBe("echo $x $X");
    expect(b.get('[title^="撤销"]').attributes("disabled")).toBeDefined();
  } finally {
    a.unmount();
    b.unmount();
  }
});

test("连续输入合并为一次撤销，移动光标开启下一次编辑", async () => {
  const w = draftEditor();
  try {
    const field = w.get("textarea");
    for (const value of ["a", "ab", "abc"]) {
      field.element.value = value;
      field.element.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
      await flushPromises();
    }
    await field.trigger("keydown", { key: "ArrowLeft" });
    field.element.value = "abdc";
    field.element.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await flushPromises();
    await field.trigger("keydown", { ctrlKey: true, key: "z" });
    expect(field.element.value).toBe("abc");
    await field.trigger("keydown", { ctrlKey: true, key: "z" });
    expect(field.element.value).toBe("echo $x $X");
    await field.trigger("keydown", { ctrlKey: true, key: "y" });
    expect(field.element.value).toBe("abc");
  } finally {
    w.unmount();
  }
});
test("编辑器参数类型和默认值一起撤销，保存后撤销会标记未保存", async () => {
  const g = {
    ...examples[0],
    commands: ["echo $BE_PARAM_v"],
    params: { v: "test" },
  };
  const w = mount(Editor, {
    props: { group: g, source: g, busy: false, error: "", closing: false },
  });
  try {
    await w.get(".param-row select").setValue("secret");
    expect(w.find(".param-row input").exists()).toBe(false);
    await w.get('[title^="撤销"]').trigger("click");
    expect(w.get(".param-row input").element.value).toBe("test");
    await w.get("textarea").setValue("pwd");
    await w.setProps({ source: { ...g, commands: ["pwd"] } });
    expect(w.get(".page-head").text()).toContain("已保存");
    await w.get('[title^="撤销"]').trigger("click");
    expect(w.get(".page-head").text()).toContain("未保存");
    expect(w.get(".param-row input").element.value).toBe("test");
  } finally {
    w.unmount();
  }
});

test("F1 和问号按页面显示已应用绑定并定位快捷键设置", async () => {
  apply({ ...defaults, searchTerminal: "Ctrl+Alt+J" });
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    const help = () => document.querySelector(".key-help")!;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1" }));
    await flushPromises();
    expect(help().textContent).toContain("Ctrl+Alt+J");
    expect(help().textContent).not.toContain("Ctrl+Shift+F");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1" }));
    await flushPromises();
    expect(help()).toBeNull();
    await w.get("[title=新增]").trigger("click");
    await w.get(".help-icon").trigger("click");
    expect(help().textContent).toContain("Ctrl+Shift+Enter");
    expect(help().textContent).not.toContain("Ctrl+Alt+J");
    (help().querySelector(".outline") as HTMLButtonElement).click();
    await flushPromises();
    expect(w.find(".options .shortcut").exists()).toBe(true);
    await w.get(".help-icon").trigger("click");
    expect(help().textContent).toContain("搜索设置");
  } finally {
    w.unmount();
    apply(defaults);
  }
});
test("局部草稿试运行只带入相关参数，排除未完成行和禁用行", async () => {
  const group = {
    ...examples[0],
    commands: ["", "echo $BE_PARAM_A", "echo off", "echo $BE_PARAM_B"],
    params: { A: "aa", B: "bb" },
    disabled: [2],
    notes: ["", "one", "", "two"],
  };
  const w = mount(Editor, {
    props: { group, busy: false, error: "", closing: false },
  });
  try {
    const fields = w.findAll("textarea");
    await fields[1].trigger("keydown", { ctrlKey: true, key: "Enter" });
    expect(w.emitted("trial")![0][0]).toMatchObject({
      commands: ["echo $BE_PARAM_A"],
      params: { A: "aa" },
      notes: ["one"],
    });
    expect((w.emitted("trial")![0][0] as any).params).not.toHaveProperty("B");
    await fields[1].trigger("keydown", {
      ctrlKey: true,
      shiftKey: true,
      key: "Enter",
    });
    expect(w.emitted("trial")![1][0]).toMatchObject({
      commands: ["echo $BE_PARAM_A", "echo $BE_PARAM_B"],
      notes: ["one", "two"],
    });
    await fields[2].trigger("keydown", { ctrlKey: true, key: "Enter" });
    expect(w.emitted("trial")).toHaveLength(2);
    expect(w.emitted("save")).toBeUndefined();
    expect(w.findAll("textarea")).toHaveLength(4);
  } finally {
    w.unmount();
  }
});
test("意外退出后可选择临时布局或上次正常退出布局，关闭设置会清除两者", async () => {
  const key = sessionKey + ".pending";
  apply({ ...defaults, restoreSpaces: true });
  const clean = JSON.stringify({
    tabs: [
      JSON.stringify({
        name: "上次",
        root: 1,
        focus: 1,
        profiles: { 1: profile(defaults) },
      }),
    ],
    active: 0,
  });
  localStorage.setItem(sessionKey, clean);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  let w = mount(App, { attachTo: document.body });
  try {
    await w.get("[title=新工作区]").trigger("click");
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(
      readSession(JSON.parse(localStorage.getItem(key)!).raw).tabs,
    ).toHaveLength(2);
    w.unmount();
    w = mount(App, { attachTo: document.body });
    await flushPromises();
    expect(w.findAll(".terminal-stub")).toHaveLength(2);
    expect(w.findAll(".terminal-stub").every((n) => !n.attributes("job"))).toBe(
      true,
    );
    w.unmount();
    confirm.mockReturnValue(false);
    w = mount(App, { attachTo: document.body });
    await flushPromises();
    expect(w.findAll(".terminal-stub")).toHaveLength(1);
    apply(defaults);
    await flushPromises();
    expect(localStorage.getItem(key)).toBeNull();
  } finally {
    w.unmount();
    apply(defaults);
    confirm.mockRestore();
    localStorage.removeItem(key);
    localStorage.removeItem(sessionKey);
  }
});
test("命令库读取失败暂停编辑，重试读取正常数据后恢复", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(Error("读取失败"));
  const w = await screen();
  try {
    expect(w.get("[title=新增]").attributes("disabled")).toBeDefined();
    await w.get(".recovery-note button").trigger("click");
    await flushPromises();
    expect(w.find(".recovery-note").exists()).toBe(false);
    expect(w.get("[title=新增]").attributes("disabled")).toBeUndefined();
  } finally {
    w.unmount();
  }
});

import { scheduleMaintenance } from "./src/logPolicy";
test("历史列表分段显示、全量搜索，合并密集保存通知", async () => {
  const records = Array.from({ length: 2000 }, (_, i) => ({
    id: String(i + 1),
    start: Date.now() - i,
    ms: 5,
    done: 1,
    terminal: 1,
    result: "成功",
    bytes: 0,
    job: {
      groups: [{ ...examples[0], name: "记录-" + (i + 1), commands: ["pwd"] }],
      bindings: [{}],
    },
  }));
  const list = vi.fn(() => ({ records, skipped: 0, folder: "logs/desktop" }));
  vi.mocked(invoke).mockImplementation(async (name, args: any) => {
    if (name === "read_groups") return raw;
    if (name === "history_list") return list();
    if (name === "history_detail")
      return { ...records[Number(args.id) - 1], attempts: [] };
    throw Error(String(name));
  });
  const w = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await w
      .findAll("button")
      .find((b) => b.text() === "执行历史与日志")!
      .trigger("click");
    await flushPromises();
    expect(w.findAll(".past-item")).toHaveLength(80);
    await w.get(".more-history").trigger("click");
    expect(w.findAll(".past-item")).toHaveLength(160);
    await w.get("#past input").setValue("记录-2000");
    await flushPromises();
    expect(w.findAll(".past-item")).toHaveLength(1);
    expect(w.get(".past-item").text()).toContain("记录-2000");
    const initial = list.mock.calls.length;
    vi.useFakeTimers();
    for (let i = 0; i < 200; i++)
      window.dispatchEvent(new Event("history-saved"));
    await vi.advanceTimersByTimeAsync(600);
    expect(list.mock.calls.length).toBe(initial + 1);
    await w.get("[title=返回终端]").trigger("click");
    window.dispatchEvent(new Event("history-saved"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(list.mock.calls.length).toBe(initial + 1);
  } finally {
    w.unmount();
    vi.useRealTimers();
  }
});
test("多终端维护任务只允许一个扫描，等待时重新检查开关", async () => {
  vi.useFakeTimers();
  let resolve!: (x: unknown[]) => void;
  const p = { ...defaults, autoArchive: true };
  const fail = vi.fn();
  vi.mocked(invoke).mockImplementation(() => new Promise((r) => (resolve = r)));
  try {
    for (let i = 0; i < 100; i++) scheduleMaintenance(p, fail);
    await vi.advanceTimersByTimeAsync(1001);
    expect(invoke).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 100; i++) scheduleMaintenance(p, fail);
    await vi.advanceTimersByTimeAsync(1500);
    expect(invoke).toHaveBeenCalledTimes(1);
    resolve([]);
    await vi.advanceTimersByTimeAsync(1100);
    expect(invoke).toHaveBeenCalledTimes(2);
    resolve([]);
    scheduleMaintenance(p, fail);
    p.autoArchive = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(fail).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
