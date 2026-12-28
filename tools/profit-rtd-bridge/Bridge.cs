// Bridge local Profit Pro (RTD) -> Supabase
// Le cotacoes de WIN/WDO do Profit Pro via RTD e grava b3_quotes e candles de
// 1 minuto em b3_candles_1m. Somente leitura de mercado: NAO envia ordens.
//
// Compilar: build.cmd  (csc .NET Framework 4.x, sem dependencias externas)
// Executar: run.cmd   ou   bin\bridge.exe --once --print

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace ProfitRtdBridge
{
    // ------------------------------------------------------------------
    // COM: RTDTrading.RtdServer (tipos confirmados na TypeLib do Profit Pro)
    // ------------------------------------------------------------------
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsDual), Guid("EC0E6191-DB51-11D3-8F3E-00C04F3651B8")]
    public interface IRtdServer
    {
        [DispId(6001)]
        int ServerStart([MarshalAs(UnmanagedType.Interface)] IRTDUpdateEvent callback);

        [DispId(6003)]
        [return: MarshalAs(UnmanagedType.Struct)]
        object ConnectData([In] int topicId,
            [In, MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)] ref object[] strings,
            [In, Out, MarshalAs(UnmanagedType.VariantBool)] ref bool newValue);

        [DispId(6004)]
        [return: MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)]
        Array RefreshData([In, Out] ref int topicCount);

        [DispId(6005)]
        void DisconnectData([In] int topicId);

        [DispId(6006)]
        int Heartbeat();

        [DispId(6002)]
        void ServerTerminate();
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsDual), Guid("A43788C1-D91B-11D3-8F39-00C04F3651B8")]
    public interface IRTDUpdateEvent
    {
        [DispId(6001)]
        void UpdateNotify();

        [DispId(6002)]
        int HeartbeatInterval { get; set; }

        [DispId(6003)]
        void Disconnect();
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.AutoDual)]
    public class RtdSink : IRTDUpdateEvent
    {
        public int NotifyCount;
        public int HeartbeatInterval { get; set; }
        public void UpdateNotify() { Interlocked.Increment(ref NotifyCount); }
        public void Disconnect() { }
    }

    public class TopicSpec
    {
        public int TopicId;
        public string Symbol;
        public string Asset;
        public string ProfitCode;
        public string Field;
    }

    public class RtdSession : IDisposable
    {
        static readonly string[] Fields = { "ULT", "ABE", "MAX", "MIN", "FEC", "VAR", "VARPTS", "NEG", "HOR", "OCP", "OVD" };
        readonly IRtdServer server;
        readonly RtdSink sink;
        readonly Dictionary<int, TopicSpec> topicsById = new Dictionary<int, TopicSpec>();
        readonly Dictionary<string, Dictionary<string, object>> values = new Dictionary<string, Dictionary<string, object>>();
        readonly Dictionary<string, string> firstError = new Dictionary<string, string>();

        public RtdSession(List<string> symbols)
        {
            Type type = Type.GetTypeFromProgID("RTDTrading.RtdServer");
            if (type == null)
                throw new InvalidOperationException("ProgID RTDTrading.RtdServer nao registrado. O Profit Pro esta instalado/aberto?");
            sink = new RtdSink();
            server = (IRtdServer)Activator.CreateInstance(type);
            int started = server.ServerStart(sink);
            if (started == 0)
            {
                throw new InvalidOperationException(
                    "ServerStart retornou 0. No Profit Pro abra Cotacoes > Exportar em Tempo Real (RTD/DDE), " +
                    "selecione RTD, marque 'Ativar transferencia de dados', inclua WING27/WDOF27 e clique em OK.");
            }
            int topicId = 1;
            foreach (string symbol in symbols)
            {
                string asset = symbol.StartsWith("WIN", StringComparison.OrdinalIgnoreCase) ? "WIN" : "WDO";
                string profitCode = symbol.ToUpperInvariant() + "_F_0";
                values[symbol] = new Dictionary<string, object>();
                foreach (string field in Fields)
                {
                    var spec = new TopicSpec { TopicId = topicId, Symbol = symbol, Asset = asset, ProfitCode = profitCode, Field = field };
                    object[] strings = new object[] { profitCode, field };
                    bool newValue = false;
                    try
                    {
                        object value = server.ConnectData(topicId, ref strings, ref newValue);
                        values[symbol][field] = value;
                        topicsById[topicId] = spec;
                        topicId++;
                    }
                    catch (Exception ex)
                    {
                        if (!firstError.ContainsKey(symbol)) firstError[symbol] = ex.Message;
                        Log.Write("RTD ConnectData falhou para " + profitCode + "|" + field + ": " + ex.Message);
                    }
                }
            }
        }

        public Dictionary<string, Dictionary<string, object>> Snapshot()
        {
            var copy = new Dictionary<string, Dictionary<string, object>>();
            foreach (var kv in values)
                copy[kv.Key] = new Dictionary<string, object>(kv.Value);
            return copy;
        }

        public string FirstError(string symbol)
        {
            string msg;
            return firstError.TryGetValue(symbol, out msg) ? msg : null;
        }

        public int NotifyCount { get { return Volatile.Read(ref sink.NotifyCount); } }

        public int Heartbeat()
        {
            return server.Heartbeat();
        }

        public static bool Diag;
        int diagDumps;

        /// <summary>Pede ao Profit os topicos alterados desde a ultima chamada.</summary>
        public int Refresh()
        {
            int count = topicsById.Count;
            if (count == 0) return 0;
            Array data = server.RefreshData(ref count);
            if (data == null) return 0;
            if (Diag && diagDumps < 4)
            {
                diagDumps++;
                DumpNode(data, "data", 0);
            }
            int updated = 0;
            if (data.Rank == 2)
            {
                // Formato do RTD (confirmado no Profit Pro em 23/12/2026):
                // data[0, i] = topicId, data[1, i] = valor (2 linhas x N colunas).
                int row0 = data.GetLowerBound(0);
                int row1 = data.GetUpperBound(0);
                int col0 = data.GetLowerBound(1);
                int col1 = data.GetUpperBound(1);
                int rows = row1 - row0 + 1;
                if (rows == 2)
                {
                    for (int col = col0; col <= col1; col++)
                    {
                        if (AssignUpdate(data.GetValue(row0, col), data.GetValue(row0 + 1, col))) updated++;
                    }
                    return updated;
                }
                if (rows > 2 && col1 - col0 + 1 == 2)
                {
                    // Variante [N, 2]: data[i, 0] = topicId, data[i, 1] = valor.
                    for (int row = row0; row <= row1; row++)
                    {
                        if (AssignUpdate(data.GetValue(row, col0), data.GetValue(row, col0 + 1))) updated++;
                    }
                    return updated;
                }
            }
            // Fallback (vetor plano em pares topicId, valor), usado so se o
            // formato acima nao for reconhecido.
            var flat = new List<object>();
            Flatten(data, flat);
            for (int i = 0; i + 1 < flat.Count; i += 2)
            {
                if (AssignUpdate(flat[i], flat[i + 1])) updated++;
            }
            return updated;
        }

        bool AssignUpdate(object topicValue, object value)
        {
            int id;
            if (!TryTopicId(topicValue, out id)) return false;
            TopicSpec spec;
            if (!topicsById.TryGetValue(id, out spec)) return false;
            values[spec.Symbol][spec.Field] = value;
            return true;
        }

        static void DumpNode(object node, string path, int depth)
        {
            Array arr = node as Array;
            if (arr == null)
            {
                Log.Write("DIAG " + path + " = " + (node == null ? "<null>" : node.ToString()) + " (" + (node == null ? "null" : node.GetType().Name) + ")");
                return;
            }
            var sb = new StringBuilder();
            sb.Append("DIAG " + path + " Array rank=" + arr.Rank);
            for (int d = 0; d < arr.Rank; d++)
                sb.Append(" dim" + d + "=" + arr.GetLowerBound(d) + ".." + arr.GetUpperBound(d));
            Log.Write(sb.ToString());
            if (depth >= 3) return;
            if (arr.Rank == 1)
            {
                for (int i = arr.GetLowerBound(0); i <= arr.GetUpperBound(0); i++)
                    DumpNode(arr.GetValue(i), path + "[" + i + "]", depth + 1);
            }
            else if (arr.Rank == 2)
            {
                for (int i = arr.GetLowerBound(0); i <= arr.GetUpperBound(0); i++)
                    for (int j = arr.GetLowerBound(1); j <= arr.GetUpperBound(1); j++)
                        DumpNode(arr.GetValue(i, j), path + "[" + i + "," + j + "]", depth + 1);
            }
        }

        static void Flatten(object value, List<object> acc)
        {
            Array array = value as Array;
            if (array == null)
            {
                acc.Add(value);
                return;
            }
            foreach (object item in array) Flatten(item, acc);
        }

        static bool TryTopicId(object value, out int id)
        {
            id = 0;
            if (value == null) return false;
            try
            {
                id = Convert.ToInt32(value, CultureInfo.InvariantCulture);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public void Dispose()
        {
            try { server.ServerTerminate(); } catch { }
            try { Marshal.FinalReleaseComObject(server); } catch { }
        }
    }

    // ------------------------------------------------------------------
    // Utilidades
    // ------------------------------------------------------------------
    public static class Log
    {
        static readonly object Gate = new object();
        static string logPath;
        static bool silent;

        public static void Init(bool quiet)
        {
            silent = quiet;
            try
            {
                string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "profit-b3-bridge");
                Directory.CreateDirectory(dir);
                logPath = Path.Combine(dir, "bridge.log");
                var info = new FileInfo(logPath);
                if (info.Exists && info.Length > 2 * 1024 * 1024)
                {
                    string old = logPath + ".1";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(logPath, old);
                }
            }
            catch { logPath = null; }
        }

        public static void Write(string message)
        {
            string line = "[" + DateTime.Now.ToString("HH:mm:ss") + "] " + message;
            if (!silent) Console.WriteLine(line);
            if (logPath == null) return;
            lock (Gate)
            {
                try { File.AppendAllText(logPath, line + Environment.NewLine, Encoding.UTF8); } catch { }
            }
        }
    }

    // ------------------------------------------------------------------
    // Alertas externos (Telegram e/ou webhook) quando o RTD para de entregar
    // cotacoes durante o pregao, e aviso de recuperacao. Somente saida de
    // texto: nenhum alerta envia ordem. Segredos ficam so no bridge.env.
    // ------------------------------------------------------------------
    public static class Alerter
    {
        static readonly object Gate = new object();
        static readonly Dictionary<string, DateTime> SentAt = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        static string telegramToken = "";
        static string telegramChat = "";
        static string webhookUrl = "";
        static int staleMinutes = 2;
        static int cooldownMinutes = 15;

        public static void Configure(Dictionary<string, string> cfg)
        {
            telegramToken = Cfg.Get(cfg, "B3_ALERT_TELEGRAM_BOT_TOKEN", "").Trim();
            telegramChat = Cfg.Get(cfg, "B3_ALERT_TELEGRAM_CHAT_ID", "").Trim();
            webhookUrl = Cfg.Get(cfg, "B3_ALERT_WEBHOOK_URL", "").Trim();
            int stale;
            staleMinutes = int.TryParse(Cfg.Get(cfg, "B3_STALE_ALERT_MINUTES", "2"), out stale) && stale >= 1 ? stale : 2;
            int cooldown;
            cooldownMinutes = int.TryParse(Cfg.Get(cfg, "B3_ALERT_COOLDOWN_MINUTES", "15"), out cooldown) && cooldown >= 0 ? cooldown : 15;
        }

        public static int StaleMinutes { get { return staleMinutes; } }
        public static int CooldownMinutes { get { return cooldownMinutes; } }
        public static bool Configured
        {
            get { return (telegramToken.Length > 0 && telegramChat.Length > 0) || webhookUrl.Length > 0; }
        }

        static string PostJson(string url, string body)
        {
            var request = (HttpWebRequest)WebRequest.Create(url);
            request.Method = "POST";
            request.Timeout = 10000;
            request.ReadWriteTimeout = 10000;
            request.KeepAlive = false;
            request.ContentType = "application/json; charset=utf-8";
            byte[] bytes = Encoding.UTF8.GetBytes(body);
            request.ContentLength = bytes.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                return reader.ReadToEnd();
            }
        }

        /// <summary>Envia o alerta pelos canais configurados. O cooldown e por tipo (stale/test/recovered).</summary>
        public static bool Send(string kind, string text, bool respectCooldown)
        {
            if (!Configured) return false;
            lock (Gate)
            {
                DateTime now = DateTime.UtcNow;
                DateTime last;
                if (respectCooldown && cooldownMinutes > 0 && SentAt.TryGetValue(kind, out last)
                    && (now - last).TotalMinutes < cooldownMinutes)
                {
                    return false;
                }
                string stamp = Cfg.BrtNow(now).ToString("dd/MM HH:mm", CultureInfo.InvariantCulture) + " BRT";
                string full = "[Bridge B3 " + stamp + "] " + text;
                var json = new JavaScriptSerializer();
                bool ok = false;
                if (telegramToken.Length > 0 && telegramChat.Length > 0)
                {
                    try
                    {
                        var payload = new Dictionary<string, object>();
                        payload["chat_id"] = telegramChat;
                        payload["text"] = full;
                        payload["disable_web_page_preview"] = true;
                        PostJson("https://api.telegram.org/bot" + telegramToken + "/sendMessage", json.Serialize(payload));
                        ok = true;
                        Log.Write("Alerta Telegram enviado (" + kind + ")");
                    }
                    catch (Exception ex)
                    {
                        // Sem URL/token no log: apenas o motivo.
                        Log.Write("Alerta Telegram falhou (" + kind + "): " + ex.Message);
                    }
                }
                if (webhookUrl.Length > 0)
                {
                    try
                    {
                        var payload = new Dictionary<string, object>();
                        payload["source"] = "profit-rtd-bridge";
                        payload["event"] = kind;
                        payload["text"] = full;
                        payload["sent_at"] = Cfg.Iso(now);
                        PostJson(webhookUrl, json.Serialize(payload));
                        ok = true;
                        Log.Write("Alerta webhook enviado (" + kind + ")");
                    }
                    catch (Exception ex)
                    {
                        Log.Write("Alerta webhook falhou (" + kind + "): " + ex.Message);
                    }
                }
                if (ok) SentAt[kind] = now;
                return ok;
            }
        }
    }

    public static class Cfg
    {
        public static readonly CultureInfo PtBr = CultureInfo.GetCultureInfo("pt-BR");
        public static readonly TimeZoneInfo Brt = TimeZoneInfo.FindSystemTimeZoneById("E. South America Standard Time");

        public static Dictionary<string, string> Load(string[] args)
        {
            var cfg = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string explicitEnv = Environment.GetEnvironmentVariable("B3_BRIDGE_ENV");
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            var candidates = new List<string>();
            if (!string.IsNullOrEmpty(explicitEnv)) candidates.Add(explicitEnv);
            candidates.Add(Path.Combine(home, ".config", "profit-b3-bridge", "bridge.env"));
            candidates.Add(Path.Combine(exeDir, "bridge.env"));
            foreach (string path in candidates)
            {
                if (!File.Exists(path)) continue;
                foreach (string raw in File.ReadAllLines(path))
                {
                    string line = raw.Trim();
                    if (line.Length == 0 || line.StartsWith("#")) continue;
                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    string key = line.Substring(0, eq).Trim();
                    string val = line.Substring(eq + 1).Trim().Trim('"');
                    cfg[key] = val;
                }
                break;
            }
            foreach (System.Collections.DictionaryEntry env in Environment.GetEnvironmentVariables())
            {
                string key = env.Key as string;
                if (key == null) continue;
                if (key.StartsWith("SUPABASE_", StringComparison.OrdinalIgnoreCase)
                    || key.StartsWith("B3_", StringComparison.OrdinalIgnoreCase))
                {
                    string val = env.Value as string;
                    if (!string.IsNullOrEmpty(val)) cfg[key] = val.Trim();
                }
            }
            return cfg;
        }

        public static string Get(Dictionary<string, string> cfg, string key, string fallback)
        {
            string v;
            return cfg.TryGetValue(key, out v) && !string.IsNullOrEmpty(v) ? v : fallback;
        }

        public static bool Flag(HashSet<string> flags, Dictionary<string, string> cfg, string flag, string cfgKey)
        {
            string v;
            if (cfgKey != null && cfg.TryGetValue(cfgKey, out v) && (v == "1" || v.Equals("true", StringComparison.OrdinalIgnoreCase))) return true;
            return flags.Contains(flag);
        }

        public static DateTime BrtNow(DateTime utc)
        {
            return TimeZoneInfo.ConvertTimeFromUtc(utc, Brt);
        }

        public static string Iso(DateTime utc)
        {
            return utc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
        }

        public static string BrtDay(DateTime utc)
        {
            return BrtNow(utc).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        }

        public static bool TryDec(object value, out decimal result)
        {
            result = 0m;
            if (value == null) return false;
            if (value is decimal) { result = (decimal)value; return true; }
            if (value is double) { result = Convert.ToDecimal((double)value, CultureInfo.InvariantCulture); return true; }
            if (value is float) { result = Convert.ToDecimal((float)value, CultureInfo.InvariantCulture); return true; }
            if (value is long) { result = (long)value; return true; }
            if (value is int) { result = (int)value; return true; }
            string text = value.ToString().Trim();
            if (text.Length == 0) return false;
            const NumberStyles styles = NumberStyles.Number | NumberStyles.AllowExponent;
            if (decimal.TryParse(text, styles, PtBr, out result)) return true;
            return decimal.TryParse(text, styles, CultureInfo.InvariantCulture, out result);
        }

        public static long? TryLong(object value)
        {
            decimal d;
            if (!TryDec(value, out d)) return null;
            return (long)Math.Round(d);
        }

        public static bool IsHoliday(string day)
        {
            return Holidays.Contains(day);
        }

        public static bool IsLateOpen(string day)
        {
            return LateOpenDays.Contains(day);
        }

        // Mesmo calendario de src/lib/b3Contracts.ts (feriados B3/nacionais 2026-2029).
        static readonly HashSet<string> Holidays = new HashSet<string>(new string[]
        {
            "2026-01-01", "2026-02-16", "2026-02-17", "2026-04-03", "2026-04-21", "2026-05-01",
            "2026-06-04", "2026-09-07", "2026-10-12", "2026-11-02", "2026-11-20",
            "2026-12-24", "2026-12-25", "2026-12-31",
            "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-26", "2027-04-21", "2027-05-01",
            "2027-05-27", "2027-09-07", "2027-10-12", "2027-11-02", "2027-11-15", "2027-11-20",
            "2027-12-24", "2027-12-25", "2027-12-31",
            "2028-01-01", "2028-02-28", "2028-02-29", "2028-04-14", "2028-04-21", "2028-05-01",
            "2028-06-15", "2028-09-07", "2028-10-12", "2028-11-02", "2028-11-15", "2028-11-20",
            "2028-12-24", "2028-12-25", "2028-12-31",
            "2029-01-01", "2029-02-12", "2029-02-13", "2029-03-30", "2029-04-21", "2029-05-01",
            "2029-05-31", "2029-09-07", "2029-10-12", "2029-11-02", "2029-11-15", "2029-11-20",
            "2029-12-24", "2029-12-25", "2029-12-31"
        });

        static readonly HashSet<string> LateOpenDays = new HashSet<string>(new string[]
        {
            "2026-02-18", "2027-02-10", "2028-03-01", "2029-02-14"
        });
    }

    public class Candle
    {
        public string Symbol;
        public string Asset;
        public DateTime BucketUtc;
        public decimal Open;
        public decimal High;
        public decimal Low;
        public decimal Close;
        public long? Trades;
        public DateTime LastUploadUtc;
    }

    public class QuoteRow
    {
        public string Symbol;
        public string Asset;
        public decimal Price;
        public decimal? Open;
        public decimal? High;
        public decimal? Low;
        public decimal? PrevClose;
        public decimal? Bid;
        public decimal? Ask;
        public decimal? VariationPct;
        public long? Trades;
        public DateTime? QuoteTimeUtc;
        public string Signature;
    }

    // ------------------------------------------------------------------
    // Bridge
    // ------------------------------------------------------------------
    public class Bridge
    {
        readonly Dictionary<string, string> cfg;
        readonly string supabaseUrl;
        readonly string serviceKey;
        readonly SupabaseRest rest;
        readonly RealOrderEngine realOrders;
        readonly int pollMs;
        readonly bool noUpload;
        readonly bool forceCandles;
        readonly bool printEveryPoll;
        readonly bool noCandles;
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly Dictionary<string, string> lastQuoteSignature = new Dictionary<string, string>();
        readonly Dictionary<string, Candle> currentCandles = new Dictionary<string, Candle>();
        DateTime nextHeartbeatUtc = DateTime.MinValue;
        DateTime nextStatusLogUtc = DateTime.MinValue;
        DateTime lastQuoteUploadUtc = DateTime.MinValue;
        DateTime lastValidQuoteUtc = DateTime.MinValue;
        DateTime lastStaleAlertUtc = DateTime.MinValue;
        bool staleAlerted;

        public Bridge(Dictionary<string, string> cfg, HashSet<string> flags, int pollMs)
        {
            this.cfg = cfg;
            Alerter.Configure(cfg);
            supabaseUrl = Cfg.Get(cfg, "SUPABASE_URL", "").TrimEnd('/');
            serviceKey = Cfg.Get(cfg, "SUPABASE_SERVICE_ROLE_KEY", "");
            rest = new SupabaseRest(supabaseUrl, serviceKey);
            this.pollMs = pollMs;
            noUpload = flags.Contains("--no-upload");
            realOrders = new RealOrderEngine(cfg, noUpload ? null : rest);
            forceCandles = Cfg.Flag(flags, cfg, "--force-candles", "B3_FORCE_CANDLES");
            noCandles = Cfg.Flag(flags, cfg, "--no-candles", "B3_NO_CANDLES");
            printEveryPoll = Cfg.Flag(flags, cfg, "--print", "B3_PRINT");
        }

        public void Run(bool once)
        {
            try
            {
                // --once e diagnostico/snapshot: nao inicia o engine de ordens reais.
                if (!once) realOrders.Start();
                RunLoop(once);
            }
            finally
            {
                if (!once) realOrders.Dispose();
            }
        }

        void RunLoop(bool once)
        {
            if (!noUpload && (supabaseUrl.Length == 0 || serviceKey.Length == 0))
            {
                throw new InvalidOperationException(
                    "SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY ausentes. Configure " +
                    "%USERPROFILE%\\.config\\profit-b3-bridge\\bridge.env ou use --no-upload para testar so o RTD.");
            }
            List<string> symbols = ResolveSymbols();
            if (symbols.Count == 0)
                throw new InvalidOperationException("Nenhum contrato ativo encontrado para WIN/WDO (veja b3_contracts ou B3_SYMBOLS).");

            bool printedUnavailable = false;
            lastValidQuoteUtc = DateTime.UtcNow;
            if (Alerter.Configured)
            {
                Log.Write("Alertas externos ativos (sem cotacoes por " + Alerter.StaleMinutes + " min no pregao; cooldown de " +
                          Alerter.CooldownMinutes + " min).");
            }
            while (true)
            {
                RtdSession session = null;
                try
                {
                    session = new RtdSession(symbols);
                    DateTime sessionOpenedUtc = DateTime.UtcNow;
                    Log.Write("RTD conectado ao Profit Pro. Topicos: " + string.Join(", ", symbols) +
                              (noUpload ? " (sem upload)" : " -> " + supabaseUrl));
                    // Snapshot inicial vem do proprio ConnectData.
                    ProcessSnapshot(session, symbols, true);
                    CheckHealth(DateTime.UtcNow);
                    if (once) return;
                    try { realOrders.Tick(); }
                    catch (Exception ordEx) { Log.Write("Engine de ordens reais: " + ordEx.Message); }

                    while (true)
                    {
                        Thread.Sleep(pollMs);
                        DateTime now = DateTime.UtcNow;
                        // Ordens reais (se B3_REAL_TRADING=true): heartbeat/fila; sem a flag e no-op.
                        try { realOrders.Tick(); }
                        catch (Exception ordEx) { Log.Write("Engine de ordens reais: " + ordEx.Message); }
                        // Rede de seguranca: se o RefreshData nao entregar atualizacoes,
                        // reconecta a cada 5 min para pegar um snapshot novo do ConnectData.
                        if ((now - sessionOpenedUtc).TotalMinutes >= 5) break;
                        try
                        {
                            int updated = session.Refresh();
                            if (now >= nextHeartbeatUtc)
                            {
                                session.Heartbeat();
                                nextHeartbeatUtc = now.AddSeconds(10);
                            }
                            ProcessSnapshot(session, symbols, false);
                            CheckHealth(now);
                            if ((updated > 0 || printEveryPoll) && now >= nextStatusLogUtc)
                            {
                                Log.Write(FormatSnapshot(session.Snapshot(), symbols, updated));
                                nextStatusLogUtc = now.AddSeconds(printEveryPoll ? 0 : 30);
                            }
                        }
                        catch (Exception ex)
                        {
                            throw new Exception("Falha ao atualizar RTD: " + ex.Message, ex);
                        }
                    }
                }
                catch (Exception ex)
                {
                    if (once) throw;
                    // RTD caiu: o relogio de coticacoes validas continua correndo e o alerta dispara.
                    CheckHealth(DateTime.UtcNow);
                    try { realOrders.Tick(); }
                    catch (Exception ordEx) { Log.Write("Engine de ordens reais: " + ordEx.Message); }
                    if (!printedUnavailable || ex.Message.IndexOf("RTD", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        Log.Write("RTD indisponivel: " + ex.Message + " | nova tentativa em 5s");
                        printedUnavailable = true;
                    }
                }
                finally
                {
                    if (session != null) session.Dispose();
                }
                if (once) return;
                Thread.Sleep(5000);
            }
        }

        /// <summary>
        /// Monitoramento do bridge: durante o pregao, se nenhuma cotacao valida chega ha
        /// B3_STALE_ALERT_MINUTES (padrao 2), envia alerta (Telegram/webhook) respeitando o
        /// cooldown. Quando as cotacoes voltam (ou o pregao fecha), envia o aviso de recuperacao.
        /// </summary>
        void CheckHealth(DateTime nowUtc)
        {
            if (!Alerter.Configured) return;
            DateTime brt = Cfg.BrtNow(nowUtc);
            bool sessionOpen = IsSessionOpen(brt);
            double staleMin = (nowUtc - lastValidQuoteUtc).TotalMinutes;
            if (sessionOpen && staleMin >= Alerter.StaleMinutes)
            {
                int minutes = (int)Math.Floor(staleMin);
                bool cooldownOver = (nowUtc - lastStaleAlertUtc).TotalMinutes >= Alerter.CooldownMinutes;
                if (!staleAlerted || cooldownOver)
                {
                    staleAlerted = true;
                    lastStaleAlertUtc = nowUtc;
                    Log.Write("Bridge sem cotacoes validas ha " + minutes + " min; disparando alerta externo.");
                    Alerter.Send("stale",
                        "Bridge B3 sem cotacoes validas do Profit Pro ha " + minutes + " min com o pregao aberto. " +
                        "Confira o Profit Pro (aberto e logado), o RTD e a conexao; cotacoes e candles do painel podem estar atrasados.",
                        false);
                }
            }
            else if (staleAlerted)
            {
                staleAlerted = false;
                Alerter.Send("recovered",
                    "Bridge B3 voltou a receber cotacoes do Profit Pro" + (sessionOpen ? "." : " (fora do pregao)."), false);
            }
        }

        List<string> ResolveSymbols()
        {
            string overrideSymbols = Cfg.Get(cfg, "B3_SYMBOLS", "");
            if (overrideSymbols.Length > 0)
            {
                var list = new List<string>();
                foreach (string part in overrideSymbols.Split(','))
                {
                    string s = part.Trim().ToUpperInvariant();
                    if (s.Length > 0) list.Add(s);
                }
                return list;
            }
            if (noUpload || supabaseUrl.Length == 0 || serviceKey.Length == 0)
            {
                return new List<string> { "WING27", "WDOF27" };
            }
            try
            {
                string body = Http("GET", "/rest/v1/b3_contracts?select=symbol,valid_from,expires_at&ativo=eq.true&order=symbol.asc", null, null);
                var rows = json.DeserializeObject(body) as object[];
                string today = Cfg.BrtDay(DateTime.UtcNow);
                string win = null, wdo = null;
                if (rows != null)
                {
                    foreach (object item in rows)
                    {
                        var row = item as Dictionary<string, object>;
                        if (row == null) continue;
                        string symbol = Convert.ToString(row["symbol"]);
                        string from = Convert.ToString(row["valid_from"]);
                        string to = Convert.ToString(row["expires_at"]);
                        if (string.CompareOrdinal(from, today) > 0 || string.CompareOrdinal(today, to) > 0) continue;
                        if (symbol.StartsWith("WIN", StringComparison.OrdinalIgnoreCase)) win = symbol;
                        else if (symbol.StartsWith("WDO", StringComparison.OrdinalIgnoreCase)) wdo = symbol;
                    }
                }
                var list = new List<string>();
                if (win != null) list.Add(win);
                if (wdo != null) list.Add(wdo);
                if (list.Count == 2) return list;
            }
            catch (Exception ex)
            {
                Log.Write("Falha ao ler b3_contracts: " + ex.Message + " | usando B3_SYMBOLS/WING27,WDOF27");
            }
            string fallback = Cfg.Get(cfg, "B3_FALLBACK_SYMBOLS", "WING27,WDOF27");
            return new List<string>(fallback.ToUpperInvariant().Split(','));
        }

        void ProcessSnapshot(RtdSession session, List<string> symbols, bool first)
        {
            Dictionary<string, Dictionary<string, object>> snapshot = session.Snapshot();
            DateTime nowUtc = DateTime.UtcNow;
            DateTime brt = Cfg.BrtNow(nowUtc);
            bool sessionOpen = IsSessionOpen(brt);
            var quoteRows = new List<QuoteRow>();
            var candleRows = new List<Dictionary<string, object>>();
            var logLines = new List<string>();

            // Mesmo sem mudanca de preco, regrava as cotacoes a cada 30 s para o app
            // saber que o bridge esta vivo (updated_at = heartbeat do bridge).
            bool heartbeatDue = (nowUtc - lastQuoteUploadUtc).TotalSeconds >= 30;
            bool anyValidQuote = false;
            foreach (string symbol in symbols)
            {
                Dictionary<string, object> raw;
                if (!snapshot.TryGetValue(symbol, out raw)) continue;
                QuoteRow quote = BuildQuote(symbol, raw, nowUtc, brt);
                if (quote == null)
                {
                    string err = session.FirstError(symbol);
                    logLines.Add(symbol + ": sem preco valido (ULT). " + (err ?? "Verifique o ativo " + symbol + " em Exportar em Tempo Real no Profit Pro."));
                    continue;
                }
                anyValidQuote = true;
                logLines.Add(FormatQuote(quote, raw));

                string previous;
                if (heartbeatDue || !lastQuoteSignature.TryGetValue(symbol, out previous) || previous != quote.Signature)
                {
                    quoteRows.Add(quote);
                    lastQuoteSignature[symbol] = quote.Signature;
                }

                if (!noCandles && (sessionOpen || forceCandles))
                {
                    Dictionary<string, object> candleRow = UpdateCandle(symbol, quote, nowUtc);
                    if (candleRow != null) candleRows.Add(candleRow);
                }
            }

            if (anyValidQuote) lastValidQuoteUtc = nowUtc;
            if (printEveryPoll || first)
            {
                foreach (string line in logLines) Log.Write(line);
            }
            if (noUpload) return;
            try
            {
                if (quoteRows.Count > 0)
                {
                    UploadQuotes(quoteRows);
                    lastQuoteUploadUtc = nowUtc;
                }
                if (candleRows.Count > 0) UploadCandles(candleRows);
            }
            catch (Exception ex)
            {
                Log.Write("Falha no upload ao Supabase: " + ex.Message);
            }
        }

        string FormatSnapshot(Dictionary<string, Dictionary<string, object>> snapshot, List<string> symbols, int updated)
        {
            var sb = new StringBuilder();
            sb.Append("Atualizacao RTD (" + updated + " topicos):");
            foreach (string symbol in symbols)
            {
                Dictionary<string, object> raw;
                if (!snapshot.TryGetValue(symbol, out raw)) continue;
                string ult = raw.ContainsKey("ULT") && raw["ULT"] != null ? raw["ULT"].ToString() : "?";
                string hor = raw.ContainsKey("HOR") && raw["HOR"] != null ? raw["HOR"].ToString() : "?";
                sb.Append(" " + symbol + "=" + ult + "@" + hor);
            }
            return sb.ToString();
        }

        string FormatQuote(QuoteRow q, Dictionary<string, object> raw)
        {
            return q.Symbol + " (" + q.Symbol + "_F_0): ULT=" + q.Price.ToString(CultureInfo.InvariantCulture) +
                   (q.Open.HasValue ? " ABE=" + q.Open.Value.ToString(CultureInfo.InvariantCulture) : "") +
                   (q.High.HasValue ? " MAX=" + q.High.Value.ToString(CultureInfo.InvariantCulture) : "") +
                   (q.Low.HasValue ? " MIN=" + q.Low.Value.ToString(CultureInfo.InvariantCulture) : "") +
                   (q.PrevClose.HasValue ? " FEC=" + q.PrevClose.Value.ToString(CultureInfo.InvariantCulture) : "") +
                   (q.VariationPct.HasValue ? " VAR=" + q.VariationPct.Value.ToString("0.###", CultureInfo.InvariantCulture) + "%" : "") +
                   (q.Trades.HasValue ? " NEG=" + q.Trades.Value : "") +
                   " HOR=" + (raw.ContainsKey("HOR") && raw["HOR"] != null ? raw["HOR"].ToString() : "?") +
                   (q.Bid.HasValue ? " OCP=" + q.Bid.Value.ToString(CultureInfo.InvariantCulture) : "") +
                   (q.Ask.HasValue ? " OVD=" + q.Ask.Value.ToString(CultureInfo.InvariantCulture) : "");
        }

        QuoteRow BuildQuote(string symbol, Dictionary<string, object> raw, DateTime nowUtc, DateTime brt)
        {
            object v;
            raw.TryGetValue("ULT", out v);
            decimal price;
            if (!Cfg.TryDec(v, out price) || price <= 0m) return null;
            var q = new QuoteRow();
            q.Symbol = symbol;
            q.Asset = symbol.StartsWith("WIN", StringComparison.OrdinalIgnoreCase) ? "WIN" : "WDO";
            q.Price = price;
            q.Open = DecOrNull(raw, "ABE");
            q.High = DecOrNull(raw, "MAX");
            q.Low = DecOrNull(raw, "MIN");
            q.PrevClose = DecOrNull(raw, "FEC");
            q.Bid = DecPositiveOrNull(raw, "OCP");
            q.Ask = DecPositiveOrNull(raw, "OVD");
            q.VariationPct = DecOrNull(raw, "VAR");
            q.Trades = Cfg.TryLong(raw.ContainsKey("NEG") ? raw["NEG"] : null);
            q.QuoteTimeUtc = ParseQuoteTime(raw.ContainsKey("HOR") ? raw["HOR"] : null, nowUtc, brt);
            q.Signature = string.Join("|", new string[]
            {
                q.Price.ToString(CultureInfo.InvariantCulture),
                Str(q.Open), Str(q.High), Str(q.Low), Str(q.PrevClose), Str(q.Bid), Str(q.Ask), Str(q.VariationPct),
                q.Trades.HasValue ? q.Trades.Value.ToString(CultureInfo.InvariantCulture) : "",
                q.QuoteTimeUtc.HasValue ? Cfg.Iso(q.QuoteTimeUtc.Value) : ""
            });
            return q;
        }

        static string Str(decimal? d)
        {
            return d.HasValue ? d.Value.ToString(CultureInfo.InvariantCulture) : "";
        }

        static decimal? DecOrNull(Dictionary<string, object> raw, string field)
        {
            object v;
            if (!raw.TryGetValue(field, out v)) return null;
            decimal d;
            return Cfg.TryDec(v, out d) ? (decimal?)d : null;
        }

        static decimal? DecPositiveOrNull(Dictionary<string, object> raw, string field)
        {
            decimal? value = DecOrNull(raw, field);
            return value.HasValue && value.Value > 0m ? value : null;
        }

        static DateTime? ParseQuoteTime(object horValue, DateTime nowUtc, DateTime brtNow)
        {
            if (horValue == null) return null;
            string text = horValue.ToString().Trim();
            TimeSpan ts;
            if (!TimeSpan.TryParse(text, CultureInfo.InvariantCulture, out ts)) return null;
            if (ts < TimeSpan.Zero || ts >= TimeSpan.FromDays(1)) return null;
            DateTime local = DateTime.SpecifyKind(brtNow.Date.Add(ts), DateTimeKind.Unspecified);
            try
            {
                DateTime utc = TimeZoneInfo.ConvertTimeToUtc(local, Cfg.Brt);
                if (utc > nowUtc.AddMinutes(10)) utc = utc.AddDays(-1);
                return utc;
            }
            catch { return null; }
        }

        public static bool IsSessionOpen(DateTime brtNow)
        {
            DayOfWeek d = brtNow.DayOfWeek;
            if (d == DayOfWeek.Saturday || d == DayOfWeek.Sunday) return false;
            string day = brtNow.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            if (Cfg.IsHoliday(day)) return false;
            int minutes = brtNow.Hour * 60 + brtNow.Minute;
            int start = Cfg.IsLateOpen(day) ? 13 * 60 : 9 * 60;
            // WIN/WDO negociam tambem no after-market; 18:35 cobre o horario observado (18:31).
            return minutes >= start && minutes <= 18 * 60 + 35;
        }

        Dictionary<string, object> UpdateCandle(string symbol, QuoteRow quote, DateTime nowUtc)
        {
            DateTime bucket = new DateTime(nowUtc.Year, nowUtc.Month, nowUtc.Day, nowUtc.Hour, nowUtc.Minute, 0, DateTimeKind.Utc);
            Candle candle;
            bool newBucket = !currentCandles.TryGetValue(symbol, out candle) || candle.BucketUtc != bucket;
            bool changed = false;
            if (newBucket)
            {
                candle = new Candle
                {
                    Symbol = symbol,
                    Asset = quote.Asset,
                    BucketUtc = bucket,
                    Open = quote.Price,
                    High = quote.Price,
                    Low = quote.Price,
                    Close = quote.Price,
                    Trades = quote.Trades,
                    LastUploadUtc = DateTime.MinValue
                };
                currentCandles[symbol] = candle;
                changed = true;
            }
            else
            {
                decimal previousClose = candle.Close;
                if (quote.Price > candle.High) { candle.High = quote.Price; changed = true; }
                if (quote.Price < candle.Low) { candle.Low = quote.Price; changed = true; }
                if (quote.Price != previousClose) { candle.Close = quote.Price; changed = true; }
                if (quote.Trades.HasValue && quote.Trades != candle.Trades) { candle.Trades = quote.Trades; changed = true; }
            }
            if (!changed) return null;
            // Limita a frequencia de upsert do candle em andamento (mercado rapido).
            if (!newBucket && (nowUtc - candle.LastUploadUtc).TotalMilliseconds < 2000) return null;
            candle.LastUploadUtc = nowUtc;
            var row = new Dictionary<string, object>();
            row["symbol"] = candle.Symbol;
            row["asset"] = candle.Asset;
            row["bucket_start"] = Cfg.Iso(candle.BucketUtc);
            row["open"] = candle.Open;
            row["high"] = candle.High;
            row["low"] = candle.Low;
            row["close"] = candle.Close;
            if (candle.Trades.HasValue) row["trades"] = candle.Trades.Value;
            row["source"] = "profit-rtd";
            return row;
        }

        void UploadQuotes(List<QuoteRow> rows)
        {
            // Um POST por linha: no upsert em lote o PostgREST exige que todos os
            // objetos tenham exatamente as mesmas chaves (PGRST102), e campos
            // opcionais como bid/ask/trades podem faltar em um dos contratos.
            foreach (QuoteRow q in rows)
            {
                var row = new Dictionary<string, object>();
                row["symbol"] = q.Symbol;
                row["asset"] = q.Asset;
                row["price"] = q.Price;
                PutOptional(row, "open", q.Open);
                PutOptional(row, "high", q.High);
                PutOptional(row, "low", q.Low);
                PutOptional(row, "prev_close", q.PrevClose);
                PutOptional(row, "bid", q.Bid);
                PutOptional(row, "ask", q.Ask);
                PutOptional(row, "variation_pct", q.VariationPct);
                if (q.Trades.HasValue) row["trades"] = q.Trades.Value;
                if (q.QuoteTimeUtc.HasValue) row["quote_time"] = Cfg.Iso(q.QuoteTimeUtc.Value);
                row["source"] = "profit-rtd";
                Http("POST", "/rest/v1/b3_quotes?on_conflict=symbol", json.Serialize(row), "resolution=merge-duplicates,return=minimal");
            }
        }

        void UploadCandles(List<Dictionary<string, object>> rows)
        {
            foreach (Dictionary<string, object> row in rows)
            {
                Http("POST", "/rest/v1/b3_candles_1m?on_conflict=symbol,bucket_start", json.Serialize(row), "resolution=merge-duplicates,return=minimal");
            }
        }

        static void PutOptional(Dictionary<string, object> row, string key, decimal? value)
        {
            if (value.HasValue) row[key] = value.Value;
        }

        string Http(string method, string pathAndQuery, string jsonBody, string prefer)
        {
            return rest.Send(method, pathAndQuery, jsonBody, prefer);
        }
    }

    public static class Program
    {
        const string Usage =
            "Uso: bridge.exe [--once] [--no-upload] [--print] [--force-candles] [--no-candles] [--interval=ms] [--quiet] [--test-alert]\n" +
            "                 [--real-status] [--check-real]\n" +
            "  --once            le o snapshot do RTD, imprime e encerra (teste rapido)\n" +
            "  --no-upload       nao grava no Supabase e nao processa ordens (somente leitura do Profit)\n" +
            "  --print           imprime a cada leitura (diagnostico)\n" +
            "  --force-candles   permite gerar candle fora do pregao (teste; nao use em producao)\n" +
            "  --interval=ms     intervalo de leitura (padrao: B3_POLL_MS ou 1500)\n" +
            "  --test-alert      envia um alerta de teste ao Telegram/webhook configurado e encerra\n" +
            "  --real-status     mostra flag/credenciais (presente/ausente) e se a ProfitDLL.dll existe; nao conecta nem envia\n" +
            "  --check-real      testa a carga da ProfitDLL e (se B3_REAL_TRADING=true e credenciais completas) o login/roteamento; NUNCA envia ordem\n" +
            "Config: %USERPROFILE%\\.config\\profit-b3-bridge\\bridge.env (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY).\n" +
            "Alertas opcionais: B3_ALERT_TELEGRAM_BOT_TOKEN + B3_ALERT_TELEGRAM_CHAT_ID, B3_ALERT_WEBHOOK_URL,\n" +
            "B3_STALE_ALERT_MINUTES (padrao 2) e B3_ALERT_COOLDOWN_MINUTES (padrao 15).\n" +
            "Ordens reais B3 (opcionais, desligadas por padrao): B3_REAL_TRADING=true e, no bridge.env,\n" +
            "B3_PROFIT_DLL_KEY, B3_PROFIT_USER, B3_PROFIT_PASSWORD, B3_PROFIT_ROUTING_PASSWORD, B3_PROFIT_ACCOUNT,\n" +
            "B3_PROFIT_BROKER_ID e (opcional) B3_PROFIT_DLL_PATH. Senhas/chaves nunca sao exibidas.\n";

        public static int Main(string[] args)
        {
            bool once = false;
            int pollMs = 0;
            var flags = new HashSet<string>();
            foreach (string arg in args)
            {
                string a = arg.ToLowerInvariant();
                if (a == "--help" || a == "-h" || a == "/?") { Console.WriteLine(Usage); return 0; }
                if (a.StartsWith("--interval="))
                {
                    int.TryParse(a.Substring("--interval=".Length), out pollMs);
                    continue;
                }
                flags.Add(a);
                if (a == "--once") once = true;
            }
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2
                Dictionary<string, string> cfg = Cfg.Load(args);
                if (pollMs <= 0)
                {
                    int cfgPoll;
                    if (int.TryParse(Cfg.Get(cfg, "B3_POLL_MS", "1500"), out cfgPoll) && cfgPoll >= 250) pollMs = cfgPoll;
                    else pollMs = 1500;
                }
                Log.Init(flags.Contains("--quiet"));
                Alerter.Configure(cfg);
                if (flags.Contains("--real-status") || flags.Contains("--check-real"))
                {
                    return RealOrderEngine.RunCheck(cfg, flags.Contains("--check-real") ? "--check-real" : "--real-status");
                }
                if (flags.Contains("--test-alert"))
                {
                    if (!Alerter.Configured)
                    {
                        Log.Write("Nenhum alerta configurado: defina B3_ALERT_TELEGRAM_BOT_TOKEN + B3_ALERT_TELEGRAM_CHAT_ID ou B3_ALERT_WEBHOOK_URL no bridge.env.");
                        return 2;
                    }
                    bool sent = Alerter.Send("test",
                        "Teste de alerta do bridge B3 (WIN/WDO). Nenhuma ordem e enviada; apenas monitoramento das cotacoes do Profit Pro.",
                        false);
                    Log.Write(sent ? "Alerta de teste enviado." : "Falha ao enviar o alerta de teste (veja o log acima).");
                    return sent ? 0 : 1;
                }
                RtdSession.Diag = flags.Contains("--diag-refresh");
                var bridge = new Bridge(cfg, flags, pollMs);
                bridge.Run(once);
                return 0;
            }
            catch (Exception ex)
            {
                Log.Write("ERRO: " + ex.Message);
                if (ex.InnerException != null) Log.Write("Detalhe: " + ex.InnerException.Message);
                return 1;
            }
        }
    }
}
