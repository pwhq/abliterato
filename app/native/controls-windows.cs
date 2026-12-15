// UI Automation on the interactive user's desktop. No global keyboard, clipboard or script evaluation.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Automation;

class WindowControls {
    static JavaScriptSerializer json = new JavaScriptSerializer();
    static List<object> rows = new List<object>();
    static List<AutomationElement> elements = new List<AutomationElement>();

    static string Short(string value, int limit) {
        return value == null ? "" : value.Substring(0, Math.Min(value.Length, limit));
    }
    static void Visit(AutomationElement element, int depth) {
        if (element == null || depth > 14 || rows.Count >= 220 || element.Current.IsPassword) return;
        object invoke, toggle, value;
        bool press = element.TryGetCurrentPattern(InvokePattern.Pattern, out invoke) || element.TryGetCurrentPattern(TogglePattern.Pattern, out toggle);
        var field = element.TryGetCurrentPattern(ValuePattern.Pattern, out value) ? (ValuePattern)value : null;
        rows.Add(new { id = rows.Count, role = element.Current.ControlType.ProgrammaticName, name = Short(element.Current.Name, 160),
                       value = field == null ? "" : Short(field.Current.Value, 500), press = press,
                       set = field != null && !field.Current.IsReadOnly });
        elements.Add(element);
        var walker = TreeWalker.ControlViewWalker;
        for (var child = walker.GetFirstChild(element); child != null && rows.Count < 220; child = walker.GetNextSibling(child)) Visit(child, depth + 1);
    }
    static object Run(Dictionary<string, object> request) {
        string op = (string)request["operation"];
        var apps = new List<object>();
        IntPtr window = IntPtr.Zero;
        foreach (var process in Process.GetProcesses()) {
            using (process) {
                try {
                    var handle = process.MainWindowHandle;
                    if (handle == IntPtr.Zero || process.MainWindowTitle.Length == 0) continue;
                    string key = process.Id + ":" + process.StartTime.ToUniversalTime().Ticks;
                    apps.Add(new { pid = process.Id, name = process.ProcessName, bundle = key });
                    if (request.ContainsKey("pid") && Convert.ToInt32(request["pid"]) == process.Id && key == (string)request["bundle"]) window = handle;
                } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
            }
        }
        if (op == "apps") return apps;
        if (window == IntPtr.Zero) throw new Exception("Open a window in the selected app, then reconnect it.");
        Visit(AutomationElement.FromHandle(window), 0);
        string revision;
        using (var sha = SHA256.Create()) revision = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(window.ToString() + json.Serialize(rows))));
        if (op == "inspect") return new { revision = revision, controls = rows };
        if (revision != (string)request["revision"]) throw new Exception("The window changed. Inspect it again before acting.");
        var target = elements[Convert.ToInt32(request["id"])];
        object pattern;
        if (target.Current.IsPassword) throw new Exception("Secure fields are unavailable.");
        if (op == "press" && target.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) ((InvokePattern)pattern).Invoke();
        else if (op == "press" && target.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) ((TogglePattern)pattern).Toggle();
        else if (op == "set" && target.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) ((ValuePattern)pattern).SetValue((string)request["text"]);
        else throw new Exception("The app did not accept this action.");
        return new { completed = true };
    }
    [MTAThread] static int Main() {
        try {
            Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false);
            Console.Write(json.Serialize(Run(json.Deserialize<Dictionary<string, object>>(Console.In.ReadToEnd())))); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
