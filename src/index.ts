// src/index.ts
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  chromium,
  firefox,
  webkit,
  devices,
  Browser,
  Page,
  BrowserContext,
  ConsoleMessage,
  Response,
} from "playwright";
import fetch from "node-fetch";
import FormData from "form-data";
import fs from "fs";
import path from "path";

// --- Configuration ---
const WRIKE_TOKEN = process.env.WRIKE_API_TOKEN;
const WRIKE_FOLDER_ID = process.env.WRIKE_FOLDER_ID;
const PROJECT_ROOT = path.join(__dirname, "..");
const VIDEO_DIR = path.join(PROJECT_ROOT, "test_videos");
const REPORT_DIR = path.join(PROJECT_ROOT, "test_reports");

if (!fs.existsSync(VIDEO_DIR)) fs.mkdirSync(VIDEO_DIR, { recursive: true });
if (!fs.existsSync(REPORT_DIR)) fs.mkdirSync(REPORT_DIR, { recursive: true });

// --- State Management ---
let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;

interface EnvConfig {
  browserType: "chromium" | "firefox" | "webkit" | "edge";
  deviceName: string | null;
  viewport: { width: number; height: number };
  isMobile: boolean;
}

let envConfig: EnvConfig = {
  browserType: "chromium",
  deviceName: null,
  viewport: { width: 2560, height: 1440 },
  isMobile: false,
};

interface TestStep {
  id: number;
  action: string;
  screenshotBase64?: string;
}

interface TestCase {
  id: string;
  name: string;
  status: "run" | "pass" | "fail";
  environment: string;
  steps: TestStep[];
  errorMessage?: string;
  videoPath?: string;
}

let currentTestCase: TestCase | null = null;
const testHistory: TestCase[] = [];
const consoleLogs: { type: string; text: string }[] = [];
const networkErrors: { url: string; status: number }[] = [];

function addTestStep(action: string, screenshotBase64?: string) {
  if (!currentTestCase) return;
  currentTestCase.steps.push({
    id: currentTestCase.steps.length + 1,
    action,
    screenshotBase64,
  });
}

function quoteCsvCell(value: string, delimiter = ",") {
  const escaped = value.replace(/"/g, '""');
  if (
    escaped.includes(delimiter) ||
    escaped.includes("\n") ||
    escaped.includes("\r") ||
    escaped.includes('"')
  ) {
    return `"${escaped}"`;
  }
  return escaped;
}

function stepsToCsv(testCase: TestCase, delimiter = ",") {
  const headers = ["id", "action", "screenshotBase64"];
  const rows = testCase.steps.map((step) => [
    step.id.toString(),
    step.action,
    step.screenshotBase64 ?? "",
  ]);
  return [headers, ...rows]
    .map((row) =>
      row.map((cell) => quoteCsvCell(cell, delimiter)).join(delimiter),
    )
    .join("\n");
}

function exportTestStepsToCsv(testCase: TestCase, fileName?: string) {
  const targetName = fileName
    ? path.isAbsolute(fileName)
      ? fileName
      : path.join(REPORT_DIR, fileName)
    : path.join(REPORT_DIR, `${testCase.id}_steps.csv`);

  fs.writeFileSync(targetName, stepsToCsv(testCase), "utf8");
  return targetName;
}

function saveTestCaseJson(testCase: TestCase, fileName?: string) {
  const targetName = fileName
    ? path.isAbsolute(fileName)
      ? fileName
      : path.join(REPORT_DIR, fileName)
    : path.join(REPORT_DIR, `${testCase.id}.json`);

  fs.writeFileSync(targetName, JSON.stringify(testCase, null, 2), "utf8");
  return targetName;
}

function loadTestCaseFromJson(filePath: string): TestCase {
  const resolvedPath = path.isAbsolute(filePath)
    ? filePath
    : path.join(REPORT_DIR, filePath);
  if (!fs.existsSync(resolvedPath))
    throw new Error(`Test case JSON file not found: ${resolvedPath}`);
  const raw = fs.readFileSync(resolvedPath, "utf8");
  return JSON.parse(raw) as TestCase;
}

function generateRecorderHtml(testCase: TestCase): string {
  const safeJson = JSON.stringify(testCase).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>QAMCP Step Recorder</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 20px; background: #f4f6f8; color: #111; }
    .panel { background: white; border-radius: 12px; box-shadow: 0 2px 14px rgba(0,0,0,0.08); padding: 24px; margin-bottom: 20px; }
    h1, h2 { margin: 0 0 16px; }
    .badge { display: inline-flex; align-items: center; padding: 6px 12px; border-radius: 999px; font-weight: 700; }
    .badge.pass { background: #d4f7dc; color: #176f39; }
    .badge.fail { background: #fbd8db; color: #8e1c24; }
    .step { padding: 14px 18px; border: 1px solid #e5e8ec; border-radius: 10px; margin-bottom: 10px; }
    .step-title { font-weight: 700; margin-bottom: 8px; }
    .controls { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 20px; }
    button { border: none; border-radius: 10px; padding: 12px 18px; font-size: 14px; cursor: pointer; background: #1d4ed8; color: white; }
    button.secondary { background: #64748b; }
    button:disabled { opacity: 0.5; cursor: default; }
    .screenshot { max-width: 100%; border-radius: 8px; margin-top: 12px; }
    .meta { display: grid; gap: 8px; }
    .meta div { line-height: 1.5; }
  </style>
</head>
<body>
  <div class="panel">
    <h1>QAMCP Step Recorder</h1>
    <div class="meta">
      <div><strong>Test Case:</strong> <span id="caseName"></span></div>
      <div><strong>Status:</strong> <span id="caseStatus"></span></div>
      <div><strong>Environment:</strong> <span id="caseEnv"></span></div>
      <div><strong>Report Path:</strong> <span id="reportHint"></span></div>
    </div>
  </div>
  <div class="panel">
    <div class="controls">
      <button id="downloadCsv">Download Steps CSV</button>
      <button id="downloadHtml">Download Recorder HTML</button>
      <button id="downloadReport" class="secondary">Download HTML Report</button>
    </div>
    <h2>Recorded Steps</h2>
    <div id="steps"></div>
  </div>
  <script>
    const testCase = ${safeJson};

    const statusEl = document.getElementById('caseStatus');
    statusEl.textContent = testCase.status.toUpperCase();
    statusEl.className = 'badge ' + testCase.status;
    document.getElementById('caseName').textContent = testCase.name;
    document.getElementById('caseEnv').textContent = testCase.environment;
    document.getElementById('reportHint').textContent = 'Open the generated HTML report or use the download buttons.';

    const stepsEl = document.getElementById('steps');
    if (!testCase.steps.length) {
      stepsEl.innerHTML = '<p>No recorded steps yet.</p>';
    } else {
      stepsEl.innerHTML = testCase.steps
        .map(function (step) {
          return '<div class="step">' +
            '<div class="step-title">' +
            step.id + '. ' + step.action +
            '</div>' +
            (step.screenshotBase64 ? '<img class="screenshot" src="data:image/png;base64,' + step.screenshotBase64 + '" />' : '') +
            '</div>';
        })
        .join('');
    }

    function createCsv() {
      const rows = [['id','action','screenshotBase64']].concat(testCase.steps.map(function (step) {
        return [
          step.id,
          step.action.replace(/"/g, '""'),
          step.screenshotBase64 || '',
        ];
      }));
      return rows.map(function (row) {
        return row.map(function (cell) {
          const cellText = String(cell);
          return /[",\n\r]/.test(cellText) ? '"' + cellText.replace(/"/g, '""') + '"' : cellText;
        }).join(',');
      }).join('\n');
    }

    function download(filename, content, type) {
      const blob = new Blob([content], { type: type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    }

    document.getElementById('downloadCsv').addEventListener('click', function () {
      download(testCase.id + '_steps.csv', createCsv(), 'text/csv;charset=utf-8;');
    });

    document.getElementById('downloadHtml').addEventListener('click', function () {
      download(testCase.id + '_recorder.html', document.documentElement.outerHTML, 'text/html;charset=utf-8;');
    });

    document.getElementById('downloadReport').addEventListener('click', function () {
      var reportHtml = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>' +
        testCase.name +
        ' Report</title></head><body><h1>' +
        testCase.name +
        '</h1>' +
        testCase.steps.map(function (step) {
          return '<div><h3>' + step.id + '. ' + step.action + '</h3>' +
            (step.screenshotBase64 ? '<img style="max-width: 100%;" src="data:image/png;base64,' + step.screenshotBase64 + '" />' : '') +
            '</div>';
        }).join('') +
        '</body></html>';
      download(testCase.id + '_report.html', reportHtml, 'text/html;charset=utf-8;');
    });
  </script>
</body>
</html>`;
}

function saveRecorderHtml(testCase: TestCase, fileName?: string) {
  const targetName = fileName
    ? path.isAbsolute(fileName)
      ? fileName
      : path.join(REPORT_DIR, fileName)
    : path.join(REPORT_DIR, `${testCase.id}_recorder.html`);

  fs.writeFileSync(targetName, generateRecorderHtml(testCase), "utf8");
  return targetName;
}

function resolveTestCase(testCaseId?: string) {
  if (testCaseId) {
    return (
      testHistory.find((tc) => tc.id === testCaseId) ||
      (currentTestCase?.id === testCaseId ? currentTestCase : null)
    );
  }

  return currentTestCase || testHistory[testHistory.length - 1] || null;
}

async function ensureBrowser() {
  if (!browser) {
    let launcher: any = chromium;
    let launchOptions: any = { headless: false };

    if (envConfig.browserType === "firefox") launcher = firefox;
    else if (envConfig.browserType === "webkit") launcher = webkit;
    else if (envConfig.browserType === "edge") {
      launcher = chromium;
      launchOptions.channel = "msedge"; // Launches actual installed Edge
    }

    const launchedBrowser = await launcher.launch(launchOptions);
    browser = launchedBrowser;

    let contextOptions: any = {
      recordVideo: { dir: VIDEO_DIR },
    };

    // Apply Device Emulation if specified
    if (envConfig.deviceName && devices[envConfig.deviceName]) {
      const deviceDesc = devices[envConfig.deviceName];
      contextOptions = { ...deviceDesc, ...contextOptions };
      contextOptions.recordVideo.size = deviceDesc.viewport; // Match video size to device
    } else {
      contextOptions.viewport = envConfig.viewport;
      contextOptions.isMobile = envConfig.isMobile;
      contextOptions.recordVideo.size = envConfig.viewport;
    }

    const createdContext = await launchedBrowser.newContext(contextOptions);
    context = createdContext;
    const createdPage = await createdContext.newPage();
    page = createdPage;

    createdPage.on("console", (msg: ConsoleMessage) =>
      consoleLogs.push({ type: msg.type(), text: msg.text() }),
    );
    createdPage.on("response", (res: Response) => {
      if (res.status() >= 400)
        networkErrors.push({ url: res.url(), status: res.status() });
    });
  }
  return page!;
}

async function closeBrowser() {
  if (browser) {
    await browser.close();
    browser = null;
    context = null;
    page = null;
  }
}

// --- Wrike API Helpers ---
async function createWrikeTask(
  title: string,
  description: string,
  priority: string,
): Promise<string> {
  if (!WRIKE_TOKEN || !WRIKE_FOLDER_ID)
    throw new Error("Wrike credentials missing.");
  const res = await fetch("https://www.wrike.com/api/v4/tasks", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WRIKE_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      title,
      description,
      priority,
      parents: [WRIKE_FOLDER_ID],
    }),
  });
  if (!res.ok) throw new Error(`Wrike Failed: ${await res.text()}`);
  const data = await res.json();
  return data.data[0].id;
}

async function uploadWrikeAttachment(
  taskId: string,
  filePath: string,
  fileName: string,
) {
  if (!fs.existsSync(filePath)) return;
  const fileBuffer = fs.readFileSync(filePath);
  const formData = new FormData();
  formData.append("file", fileBuffer, {
    filename: fileName,
  });
  const res = await fetch(
    `https://www.wrike.com/api/v4/tasks/${taskId}/attachments`,
    {
      method: "POST",
      headers: Object.assign(
        { Authorization: `Bearer ${WRIKE_TOKEN}` },
        formData.getHeaders(),
      ),
      body: formData,
    },
  );
  if (!res.ok) console.error(`Upload failed:`, await res.text());
}

// --- HTML Report Generator ---
function generateHtmlReport(testCase: TestCase): string {
  const stepsHtml = testCase.steps
    .map(
      (s) => `
        <li><strong>${s.action}</strong>
        ${s.screenshotBase64 ? `<br/><img src="data:image/png;base64,${s.screenshotBase64}" style="max-width: 400px; margin-top: 10px; border: 1px solid #ddd;"/>` : ""}</li>
    `,
    )
    .join("");

  const statusColor =
    testCase.status === "pass"
      ? "#28a745"
      : testCase.status === "fail"
        ? "#dc3545"
        : "#ffc107";

  return `
        <!DOCTYPE html><html><head><title>${testCase.name}</title>
        <style>body{font-family:Arial,sans-serif;margin:40px;} .status{padding:5px 10px;border-radius:4px;color:white;background:${statusColor};} .env{background:#f8f9fa;padding:10px;border-radius:4px;margin-bottom:20px;}</style>
        </head><body>
        <h1>Test: ${testCase.name} <span class="status">${testCase.status.toUpperCase()}</span></h1>
        <div class="env"><strong>Environment:</strong> ${testCase.environment}</div>
        ${testCase.errorMessage ? `<p style="color:red;"><strong>Error:</strong> ${testCase.errorMessage}</p>` : ""}
        <h2>Steps & Visuals</h2><ol>${stepsHtml}</ol>
        ${testCase.videoPath ? `<h2>Session Video</h2><video controls width="600"><source src="${path.resolve(testCase.videoPath)}" type="video/webm"></video>` : ""}
        </body></html>`;
}

function parseCsv(raw: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentValue = "";
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    const nextChar = raw[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        currentValue += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (!inQuotes && char === delimiter) {
      currentRow.push(currentValue.trim());
      currentValue = "";
      continue;
    }

    if (!inQuotes && (char === "\n" || char === "\r")) {
      if (char === "\r" && raw[i + 1] === "\n") i++;
      if (currentValue.length || currentRow.length) {
        currentRow.push(currentValue.trim());
        rows.push(currentRow);
      }
      currentRow = [];
      currentValue = "";
      continue;
    }

    currentValue += char;
  }

  if (currentValue.length || currentRow.length) {
    currentRow.push(currentValue.trim());
    rows.push(currentRow);
  }

  return rows.filter((row) => row.length > 0);
}

function csvRowsToObjects(rows: string[][]) {
  const headers = rows[0] || [];
  return rows.slice(1).map((row) => {
    const obj: any = {};
    headers.forEach((header, index) => {
      obj[header.trim()] = row[index]?.trim() ?? "";
    });
    return obj;
  });
}

function normalizeCsvStep(row: any) {
  return {
    action: (
      row.action ||
      row.Action ||
      row.step ||
      row.Step ||
      ""
    ).toLowerCase(),
    selector: row.selector || row.Selector || "",
    value: row.value || row.Value || "",
    url: row.url || row.URL || "",
    timeout: row.timeout ? Number(row.timeout) : undefined,
    text: row.text || row.Text || "",
    description: row.description || row.Description || "",
    take_screenshot:
      row.take_screenshot === "true" ||
      row.take_screenshot === "1" ||
      row.take_screenshot === true,
  };
}

async function executeCsvStep(step: ReturnType<typeof normalizeCsvStep>) {
  const page = await ensureBrowser();

  switch (step.action) {
    case "navigate":
      await page.goto(step.url);
      break;
    case "click":
      await page.click(step.selector);
      break;
    case "type":
    case "fill":
      await page.fill(step.selector, step.value);
      break;
    case "hover":
      await page.hover(step.selector);
      break;
    case "dblclick":
      await page.dblclick(step.selector);
      break;
    case "select_option":
      await page.selectOption(step.selector, step.value);
      break;
    case "check":
      await page.check(step.selector);
      break;
    case "uncheck":
      await page.uncheck(step.selector);
      break;
    case "press":
      await page.press(step.selector, step.value);
      break;
    case "wait_for_selector":
      await page.waitForSelector(step.selector, {
        timeout: step.timeout,
      });
      break;
    case "wait_for_timeout":
      await page.waitForTimeout(step.timeout ?? 1000);
      break;
    case "set_content":
      await page.setContent(step.value);
      break;
    case "reload":
      await page.reload();
      break;
    case "screenshot": {
      const screenshot = await page.screenshot();
      return screenshot.toString("base64");
    }
    case "log_step":
      return step.description || step.value || step.selector || "Logged step";
    default:
      throw new Error(`Unsupported CSV action: ${step.action}`);
  }
  return step.description || `Executed ${step.action}`;
}

async function runCsvTestPlan(options: {
  csvPath?: string;
  csvData?: string;
  delimiter?: string;
  name: string;
}) {
  let rawCsv = "";
  if (options.csvData) {
    rawCsv = options.csvData;
  } else if (options.csvPath) {
    const resolvedPath = path.isAbsolute(options.csvPath)
      ? options.csvPath
      : path.join(PROJECT_ROOT, options.csvPath);
    if (!fs.existsSync(resolvedPath))
      throw new Error(`CSV file not found: ${resolvedPath}`);
    rawCsv = fs.readFileSync(resolvedPath, "utf8");
  } else {
    throw new Error("Either csv_path or csv_data is required.");
  }

  const rows = parseCsv(rawCsv, options.delimiter ?? ",");
  if (!rows.length) throw new Error("CSV file contains no rows.");
  const steps = csvRowsToObjects(rows).map(normalizeCsvStep);

  await closeBrowser();
  await ensureBrowser();

  const envStr = `${envConfig.browserType.toUpperCase()} | ${envConfig.deviceName || `Custom Viewport (${envConfig.viewport.width}x${envConfig.viewport.height})`}`;
  currentTestCase = {
    id: Date.now().toString(),
    name: options.name,
    status: "run",
    environment: envStr,
    steps: [],
  };

  for (const step of steps) {
    const actionResult = await executeCsvStep(step);
    const testStep: TestStep = {
      id: currentTestCase.steps.length + 1,
      action: step.action || "unknown",
    };
    if (step.take_screenshot) {
      const screenshotData = await (await ensureBrowser()).screenshot();
      testStep.screenshotBase64 = screenshotData.toString("base64");
    }
    if (actionResult && typeof actionResult === "string") {
      testStep.action += `: ${actionResult}`;
    }
    currentTestCase.steps.push(testStep);
  }

  currentTestCase.status = "pass";
  const reportPath = path.join(REPORT_DIR, `${currentTestCase.id}_report.html`);
  fs.writeFileSync(reportPath, generateHtmlReport(currentTestCase), "utf8");
  testHistory.push(currentTestCase);
  const executedTc = currentTestCase;
  currentTestCase = null;

  return { reportPath, testCase: executedTc };
}

// --- MCP Server Setup ---
const server = new Server(
  { name: "qa-cross-platform-mcp", version: "3.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "setup_environment",
        description:
          "Configure the browser and device BEFORE starting a test. Examples: Desktop Chrome, Firefox, Edge, iPhone 16, Pixel 5, iPad Pro.",
        inputSchema: {
          type: "object",
          properties: {
            browser: {
              type: "string",
              enum: ["chromium", "firefox", "webkit", "edge"],
              description:
                "Browser engine. Use 'webkit' for iOS/Safari, 'edge' for MS Edge.",
            },
            device: {
              type: "string",
              description:
                "Device name from Playwright's device list (e.g., 'iPhone 16', 'Pixel 5', 'iPad Pro generator'). Leave empty for desktop.",
            },
            viewport_width: {
              type: "number",
              description: "Custom viewport width (ignored if device is set)",
            },
            viewport_height: {
              type: "number",
              description: "Custom viewport height (ignored if device is set)",
            },
            is_mobile: {
              type: "boolean",
              description:
                "Simulate mobile touch events (ignored if device is set)",
            },
          },
          required: ["browser"],
        },
      },
      {
        name: "start_test_case",
        description: "Initialize a new test case tracking session",
        inputSchema: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
        },
      },
      {
        name: "navigate",
        description: "Navigate to URL",
        inputSchema: {
          type: "object",
          properties: { url: { type: "string" } },
          required: ["url"],
        },
      },
      {
        name: "click",
        description: "Click element",
        inputSchema: {
          type: "object",
          properties: { selector: { type: "string" } },
          required: ["selector"],
        },
      },
      {
        name: "type",
        description: "Type text into an input",
        inputSchema: {
          type: "object",
          properties: {
            selector: { type: "string" },
            text: { type: "string" },
            delay: { type: "number" },
          },
          required: ["selector", "text"],
        },
      },
      {
        name: "hover",
        description: "Hover over an element",
        inputSchema: {
          type: "object",
          properties: { selector: { type: "string" } },
          required: ["selector"],
        },
      },
      {
        name: "dblclick",
        description: "Double-click an element",
        inputSchema: {
          type: "object",
          properties: { selector: { type: "string" } },
          required: ["selector"],
        },
      },
      {
        name: "select_option",
        description: "Select a value in a dropdown",
        inputSchema: {
          type: "object",
          properties: {
            selector: { type: "string" },
            value: { type: ["string", "array"] },
            label: { type: ["string", "array"] },
            index: { type: ["number", "array"] },
          },
          required: ["selector"],
        },
      },
      {
        name: "check",
        description: "Check a checkbox or radio button",
        inputSchema: {
          type: "object",
          properties: { selector: { type: "string" } },
          required: ["selector"],
        },
      },
      {
        name: "uncheck",
        description: "Uncheck a checkbox",
        inputSchema: {
          type: "object",
          properties: { selector: { type: "string" } },
          required: ["selector"],
        },
      },
      {
        name: "press",
        description: "Press a keyboard key",
        inputSchema: {
          type: "object",
          properties: {
            selector: { type: "string" },
            key: { type: "string" },
          },
          required: ["selector", "key"],
        },
      },
      {
        name: "wait_for_selector",
        description: "Wait for an element matching selector",
        inputSchema: {
          type: "object",
          properties: {
            selector: { type: "string" },
            timeout: { type: "number" },
          },
          required: ["selector"],
        },
      },
      {
        name: "wait_for_timeout",
        description: "Wait for a fixed amount of time",
        inputSchema: {
          type: "object",
          properties: { timeout: { type: "number" } },
          required: ["timeout"],
        },
      },
      {
        name: "title",
        description: "Get the current page title",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "current_url",
        description: "Get the current page URL",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "set_content",
        description: "Set HTML content on the current page",
        inputSchema: {
          type: "object",
          properties: { html: { type: "string" } },
          required: ["html"],
        },
      },
      {
        name: "reload",
        description: "Reload the current page",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "evaluate",
        description: "Evaluate JavaScript in the page context",
        inputSchema: {
          type: "object",
          properties: {
            expression: { type: "string" },
            arg: {
              type: ["string", "number", "boolean", "object", "array", "null"],
            },
          },
          required: ["expression"],
        },
      },
      {
        name: "playwright_command",
        description: "Run a generic Playwright page method by name",
        inputSchema: {
          type: "object",
          properties: {
            command: { type: "string" },
            args: { type: "array" },
          },
          required: ["command"],
        },
      },
      {
        name: "new_page",
        description: "Open a new browser page",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "close_page",
        description: "Close the current browser page",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "pages",
        description: "List open pages with URLs",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "current_page_count",
        description: "Get the number of open pages",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "get_cookies",
        description: "Get cookies for the current browser context",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "set_cookie",
        description: "Set a cookie into the current browser context",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string" },
            value: { type: "string" },
            url: { type: "string" },
            domain: { type: "string" },
            path: { type: "string" },
            expires: { type: "number" },
            httpOnly: { type: "boolean" },
            secure: { type: "boolean" },
            sameSite: { type: "string", enum: ["Strict", "Lax", "None"] },
          },
          required: ["name", "value", "url"],
        },
      },
      {
        name: "clear_cookies",
        description: "Clear all cookies in the current browser context",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "run_csv_test_plan",
        description: "Execute a CSV-based test plan and generate a report",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string" },
            csv_path: { type: "string" },
            csv_data: { type: "string" },
            delimiter: { type: "string" },
          },
          required: ["name"],
        },
      },
      {
        name: "screenshot",
        description: "Take screenshot",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "log_step",
        description: "Log a manual step and optionally take a screenshot",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string" },
            take_screenshot: { type: "boolean" },
          },
          required: ["action"],
        },
      },
      {
        name: "finish_test_case",
        description: "Mark test case as pass or fail",
        inputSchema: {
          type: "object",
          properties: {
            status: { type: "string", enum: ["pass", "fail"] },
            error_message: { type: "string" },
          },
          required: ["status"],
        },
      },
      {
        name: "generate_report",
        description: "Generate an HTML report for the current test case",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "export_test_steps_csv",
        description: "Export recorded test steps to a CSV file",
        inputSchema: {
          type: "object",
          properties: {
            test_case_id: { type: "string" },
            file_path: { type: "string" },
          },
        },
      },
      {
        name: "generate_recorder_ui",
        description:
          "Generate a visual recorder HTML application for the current or specified test case",
        inputSchema: {
          type: "object",
          properties: {
            test_case_id: { type: "string" },
            file_path: { type: "string" },
          },
        },
      },
      {
        name: "create_wrike_ticket",
        description:
          "Create a Wrike bug ticket with video, screenshots, and steps",
        inputSchema: {
          type: "object",
          properties: {
            priority: {
              type: "string",
              enum: ["Low", "Normal", "High", "Critical"],
            },
            issue_type: { type: "string" },
          },
          required: ["priority", "issue_type"],
        },
      },
      {
        name: "reset_browser",
        description: "Close the current browser and reset the environment",
        inputSchema: { type: "object", properties: {} },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "setup_environment":
        await closeBrowser(); // Close existing if re-configuring
        envConfig.browserType = args!.browser as any;
        envConfig.deviceName = (args!.device as string) || null;
        if (args!.viewport_width && args!.viewport_height) {
          envConfig.viewport = {
            width: args!.viewport_width as number,
            height: args!.viewport_height as number,
          };
        }
        envConfig.isMobile = (args!.is_mobile as boolean) || false;
        return {
          content: [
            {
              type: "text",
              text: `Environment set: ${envConfig.browserType} ${envConfig.deviceName || "Desktop"}`,
            },
          ],
        };

      case "reset_browser":
        await closeBrowser();
        return {
          content: [{ type: "text", text: "Browser closed and reset." }],
        };

      case "start_test_case":
        const p = await ensureBrowser();
        const envStr = `${envConfig.browserType.toUpperCase()} | ${envConfig.deviceName || `Custom Viewport (${envConfig.viewport.width}x${envConfig.viewport.height})`}`;
        currentTestCase = {
          id: Date.now().toString(),
          name: args!.name as string,
          status: "run",
          environment: envStr,
          steps: [],
        };
        return {
          content: [
            {
              type: "text",
              text: `Started test case: ${currentTestCase.name} on ${envStr}`,
            },
          ],
        };

      case "navigate":
        await (await ensureBrowser()).goto(args!.url as string);
        addTestStep(`navigate: ${args!.url as string}`);
        return { content: [{ type: "text", text: `Navigated` }] };
      case "click":
        await (await ensureBrowser()).click(args!.selector as string);
        addTestStep(`click: ${args!.selector as string}`);
        return { content: [{ type: "text", text: `Clicked` }] };
      case "type":
        await (
          await ensureBrowser()
        ).type(
          args!.selector as string,
          args!.text as string,
          args!.delay ? { delay: args!.delay as number } : undefined,
        );
        addTestStep(
          `type: ${args!.selector as string} -> ${args!.text as string}`,
        );
        return { content: [{ type: "text", text: `Typed` }] };
      case "hover":
        await (await ensureBrowser()).hover(args!.selector as string);
        addTestStep(`hover: ${args!.selector as string}`);
        return { content: [{ type: "text", text: `Hovered` }] };
      case "dblclick":
        await (await ensureBrowser()).dblclick(args!.selector as string);
        addTestStep(`dblclick: ${args!.selector as string}`);
        return { content: [{ type: "text", text: `Double-clicked` }] };
      case "select_option":
        await (
          await ensureBrowser()
        ).selectOption(args!.selector as string, {
          value: args!.value as any,
          label: args!.label as any,
          index: args!.index as any,
        });
        addTestStep(
          `select_option: ${args!.selector as string} -> ${
            args!.value ?? args!.label ?? args!.index
          }`,
        );
        return { content: [{ type: "text", text: `Option selected` }] };
      case "check":
        await (await ensureBrowser()).check(args!.selector as string);
        addTestStep(`check: ${args!.selector as string}`);
        return { content: [{ type: "text", text: `Checked` }] };
      case "uncheck":
        await (await ensureBrowser()).uncheck(args!.selector as string);
        addTestStep(`uncheck: ${args!.selector as string}`);
        return { content: [{ type: "text", text: `Unchecked` }] };
      case "press":
        await (
          await ensureBrowser()
        ).press(args!.selector as string, args!.key as string);
        addTestStep(
          `press: ${args!.selector as string} -> ${args!.key as string}`,
        );
        return { content: [{ type: "text", text: `Pressed ${args!.key}` }] };
      case "wait_for_selector":
        await (
          await ensureBrowser()
        ).waitForSelector(args!.selector as string, {
          timeout: args!.timeout as number | undefined,
        });
        addTestStep(`wait_for_selector: ${args!.selector as string}`);
        return { content: [{ type: "text", text: `Selector ready` }] };
      case "wait_for_timeout":
        await (await ensureBrowser()).waitForTimeout(args!.timeout as number);
        addTestStep(`wait_for_timeout: ${args!.timeout as number}ms`);
        return {
          content: [{ type: "text", text: `Waited ${args!.timeout}ms` }],
        };
      case "title": {
        const title = await (await ensureBrowser()).title();
        addTestStep(`title: ${title}`);
        return { content: [{ type: "text", text: title }] };
      }
      case "current_url": {
        const url = (await ensureBrowser()).url();
        addTestStep(`current_url: ${url}`);
        return { content: [{ type: "text", text: url }] };
      }
      case "set_content":
        await (await ensureBrowser()).setContent(args!.html as string);
        addTestStep(`set_content`);
        return { content: [{ type: "text", text: `Content set` }] };
      case "reload":
        await (await ensureBrowser()).reload();
        addTestStep(`reload`);
        return { content: [{ type: "text", text: `Reloaded` }] };
      case "evaluate": {
        const result = await (
          await ensureBrowser()
        ).evaluate(args!.expression as string, args!.arg);
        addTestStep(`evaluate: ${args!.expression as string}`);
        return {
          content: [
            { type: "text", text: `Result: ${JSON.stringify(result)}` },
          ],
        };
      }
      case "playwright_command": {
        const page = await ensureBrowser();
        const commandName = args!.command as string;
        const pageFn = (page as any)[commandName];
        if (typeof pageFn !== "function")
          throw new Error(`Playwright method not found: ${commandName}`);
        const result = await pageFn.apply(page, args!.args || []);
        addTestStep(
          `playwright_command: ${commandName} ${JSON.stringify(
            args!.args || [],
          )}`,
        );
        return {
          content: [
            {
              type: "text",
              text: `Playwright command result: ${JSON.stringify(result)}`,
            },
          ],
        };
      }
      case "new_page": {
        const currentPage = await ensureBrowser();
        const newPage = await currentPage.context().newPage();
        page = newPage;
        newPage.on("console", (msg: ConsoleMessage) =>
          consoleLogs.push({ type: msg.type(), text: msg.text() }),
        );
        newPage.on("response", (res: Response) => {
          if (res.status() >= 400)
            networkErrors.push({ url: res.url(), status: res.status() });
        });
        addTestStep(`new_page`);
        return { content: [{ type: "text", text: `Opened new page` }] };
      }
      case "close_page": {
        if (!page) throw new Error("No active page to close.");
        await page.close();
        const pages = page.context().pages();
        page = pages.length ? pages[0] : null;
        addTestStep(`close_page`);
        return {
          content: [
            {
              type: "text",
              text: `Closed page, active pages: ${page ? pages.length : 0}`,
            },
          ],
        };
      }
      case "pages": {
        const currentPage = await ensureBrowser();
        const pages = currentPage.context().pages();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                pages.map((p) => ({
                  url: p.url(),
                  title: p.title ? p.title() : undefined,
                })),
              ),
            },
          ],
        };
      }
      case "current_page_count": {
        const currentPage = await ensureBrowser();
        return {
          content: [
            { type: "text", text: `${currentPage.context().pages().length}` },
          ],
        };
      }
      case "get_cookies": {
        const currentPage = await ensureBrowser();
        const cookies = await currentPage.context().cookies();
        return {
          content: [{ type: "text", text: JSON.stringify(cookies) }],
        };
      }
      case "set_cookie": {
        const currentPage = await ensureBrowser();
        await currentPage.context().addCookies([
          {
            name: args!.name as string,
            value: args!.value as string,
            url: args!.url as string,
            domain: args!.domain as string | undefined,
            path: args!.path as string | undefined,
            expires: args!.expires as number | undefined,
            httpOnly: args!.httpOnly as boolean | undefined,
            secure: args!.secure as boolean | undefined,
            sameSite: args!.sameSite as any,
          },
        ]);
        return { content: [{ type: "text", text: `Cookie set` }] };
      }
      case "clear_cookies": {
        const currentPage = await ensureBrowser();
        await currentPage.context().clearCookies();
        addTestStep(`clear_cookies`);
        return { content: [{ type: "text", text: `Cookies cleared` }] };
      }
      case "run_csv_test_plan": {
        const result = await runCsvTestPlan({
          name: args!.name as string,
          csvPath: args!.csv_path as string | undefined,
          csvData: args!.csv_data as string | undefined,
          delimiter: args!.delimiter as string | undefined,
        });
        return {
          content: [
            {
              type: "text",
              text: `CSV test plan executed. Report: ${result.reportPath}`,
            },
          ],
        };
      }
      case "screenshot":
        const buf = await (await ensureBrowser()).screenshot();
        return {
          content: [
            {
              type: "image",
              data: buf.toString("base64"),
              mimeType: "image/png",
            },
          ],
        };

      case "log_step":
        if (!currentTestCase) throw new Error("No active test case.");
        const step: TestStep = {
          id: currentTestCase.steps.length + 1,
          action: args!.action as string,
        };
        if (args!.take_screenshot) {
          const imgBuf = await (await ensureBrowser()).screenshot();
          step.screenshotBase64 = imgBuf.toString("base64");
        }
        currentTestCase.steps.push(step);
        return { content: [{ type: "text", text: `Logged step ${step.id}` }] };

      case "finish_test_case":
        if (!currentTestCase) throw new Error("No active test case.");
        currentTestCase.status = args!.status as "pass" | "fail";
        currentTestCase.errorMessage = args!.error_message as
          | string
          | undefined;
        const activeVideo = page?.video();
        if (activeVideo) {
          const videoPath = path.join(VIDEO_DIR, `${currentTestCase.id}.webm`);
          await activeVideo.saveAs(videoPath);
          currentTestCase.videoPath = videoPath;
        }
        testHistory.push(currentTestCase);
        saveTestCaseJson(currentTestCase);
        const tc = currentTestCase;
        currentTestCase = null;
        return {
          content: [
            {
              type: "text",
              text: `Test case "${tc.name}" finished: ${tc.status}`,
            },
          ],
        };

      case "generate_report":
        if (!testHistory.length) throw new Error("No finished test cases.");
        const tcForReport = testHistory[testHistory.length - 1];
        const html = generateHtmlReport(tcForReport);
        const reportPath = path.join(
          REPORT_DIR,
          `${tcForReport.id}_report.html`,
        );
        fs.writeFileSync(reportPath, html);
        return {
          content: [{ type: "text", text: `Report generated: ${reportPath}` }],
        };

      case "export_test_steps_csv": {
        const tc = resolveTestCase(args!.test_case_id as string | undefined);
        if (!tc) throw new Error("No test case found to export.");
        const csvPath = exportTestStepsToCsv(
          tc,
          args!.file_path as string | undefined,
        );
        return {
          content: [
            {
              type: "text",
              text: `Test steps exported to CSV: ${csvPath}`,
            },
          ],
        };
      }

      case "generate_recorder_ui": {
        const tc = resolveTestCase(args!.test_case_id as string | undefined);
        if (!tc) throw new Error("No test case found to generate recorder UI.");
        const uiPath = saveRecorderHtml(
          tc,
          args!.file_path as string | undefined,
        );
        return {
          content: [
            {
              type: "text",
              text: `Recorder UI generated: ${uiPath}`,
            },
          ],
        };
      }

      case "create_wrike_ticket":
        if (!testHistory.length) throw new Error("No finished test cases.");
        const failedTc =
          testHistory.find((t) => t.status === "fail") ||
          testHistory[testHistory.length - 1];
        const stepsText = failedTc.steps
          .map((s) => `<li>${s.action}</li>`)
          .join("");

        const currentUrl = page?.url() ?? "unknown";
        const description = `
                    <h3>Environment: ${failedTc.environment}</h3>
                    <h3>Issue Type: ${args!.issue_type}</h3>
                    <h3>Steps to Recreate:</h3><ol>${stepsText}</ol>
                    <h3>Diagnostics:</h3>
                    <p>URL: ${currentUrl}</p>
                    <p>Console Errors: ${consoleLogs.filter((l) => l.type === "error").length}</p>
                `;

        const taskId = await createWrikeTask(
          `[BUG][${failedTc.environment}] ${failedTc.name}`,
          description,
          args!.priority as string,
        );
        if (failedTc.videoPath)
          await uploadWrikeAttachment(
            taskId,
            failedTc.videoPath,
            "session_recording.webm",
          );

        const lastScreenshot = [...failedTc.steps]
          .reverse()
          .find((s) => s.screenshotBase64);
        if (lastScreenshot) {
          const imgPath = path.join(VIDEO_DIR, `${failedTc.id}_snapshot.png`);
          fs.writeFileSync(
            imgPath,
            Buffer.from(lastScreenshot.screenshotBase64!, "base64"),
          );
          await uploadWrikeAttachment(taskId, imgPath, "failure_snapshot.png");
        }
        return {
          content: [
            { type: "text", text: `Wrike ticket created! ID: ${taskId}` },
          ],
        };

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error: any) {
    return {
      content: [{ type: "text", text: `Error: ${error.message}` }],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Cross-Platform QA Playwright MCP Server running on stdio");
}

main().catch(console.error);
