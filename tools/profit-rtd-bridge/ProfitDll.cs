// Ordens reais B3 (WIN/WDO) via ProfitDLL - OPCIONAL e DESLIGADO POR PADRAO.
//
// - So carrega a DLL e inicializa login quando B3_REAL_TRADING=true no
//   bridge.env E todas as credenciais estao presentes (chave, usuario, senha
//   de login e senha de roteamento). Sem a flag, o bridge apenas reporta
//   status "desligado" em b3_bridge_status e nunca chama SendOrder.
// - Nenhum segredo (chave/senhas) e gravado em log, banco ou impresso.
// - O bridge so ENVIA e CANCELA ordens criadas pelo app (tabela
//   b3_real_orders, mode = 'profitdll'). A gestao da posicao preenchida
//   (stop, saida) e manual no Profit Pro; nao ha envio automatico de stop
//   nem de zeragem.
// - Callbacks da ProfitDLL rodam na ConnectorThread: apenas enfileiram
//   eventos; toda chamada a DLL e todo acesso HTTP acontecem na thread do
//   bridge (Tick).
// - C# 5 (csc .NET Framework 4.x), sem dependencias externas.

using System;
using System.Collections.Concurrent;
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
    // HTTP Supabase (service_role; usado pelo bridge e pelo engine de ordens)
    // ------------------------------------------------------------------
    public class SupabaseRest
    {
        public readonly string Url;
        public readonly string Key;

        public SupabaseRest(string url, string key)
        {
            Url = (url ?? "").TrimEnd('/');
            Key = key ?? "";
        }

        public bool Configured
        {
            get { return Url.Length > 0 && Key.Length > 0; }
        }

        public string Send(string method, string pathAndQuery, string jsonBody, string prefer)
        {
            var request = (HttpWebRequest)WebRequest.Create(Url + pathAndQuery);
            request.Method = method;
            request.Timeout = 15000;
            request.ReadWriteTimeout = 15000;
            request.KeepAlive = false;
            request.Headers["apikey"] = Key;
            request.Headers["Authorization"] = "Bearer " + Key;
            if (!string.IsNullOrEmpty(prefer)) request.Headers["Prefer"] = prefer;
            if (jsonBody != null)
            {
                request.ContentType = "application/json; charset=utf-8";
                byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
                request.ContentLength = bytes.Length;
                using (Stream stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
            }
            try
            {
                using (var response = (HttpWebResponse)request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (WebException ex)
            {
                string detail = ex.Message;
                var response = ex.Response as HttpWebResponse;
                if (response != null)
                {
                    try
                    {
                        using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                            detail = (int)response.StatusCode + " " + reader.ReadToEnd();
                    }
                    catch { }
                }
                throw new Exception(method + " " + pathAndQuery + " -> " + detail);
            }
        }
    }

    // ------------------------------------------------------------------
    // ABI ProfitDLL (WinDLL / stdcall). Layouts seguem o wrapper publico
    // diogojrdev/profitdll-wrapper (estruturas, callbacks e enums).
    // ------------------------------------------------------------------
    [StructLayout(LayoutKind.Sequential)]
    public struct TConnectorAccountIdentifier
    {
        public byte Version;
        public int BrokerID;
        [MarshalAs(UnmanagedType.LPWStr)] public string AccountID;
        [MarshalAs(UnmanagedType.LPWStr)] public string SubAccountID;
        public long Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TConnectorAssetIdentifier
    {
        public byte Version;
        [MarshalAs(UnmanagedType.LPWStr)] public string Ticker;
        [MarshalAs(UnmanagedType.LPWStr)] public string Exchange;
        public byte FeedType;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TConnectorOrderIdentifier
    {
        public byte Version;
        public long LocalOrderID;
        [MarshalAs(UnmanagedType.LPWStr)] public string ClOrderID;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TConnectorSendOrder
    {
        public byte Version;
        public TConnectorAccountIdentifier AccountID;
        public TConnectorAssetIdentifier AssetID;
        [MarshalAs(UnmanagedType.LPWStr)] public string Password;
        public byte OrderType;
        public byte OrderSide;
        public double Price;
        public double StopPrice;
        public long Quantity;
        public long MessageID;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TConnectorCancelOrder
    {
        public byte Version;
        public TConnectorAccountIdentifier AccountID;
        public TConnectorOrderIdentifier OrderID;
        [MarshalAs(UnmanagedType.LPWStr)] public string Password;
        public long MessageID;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct TConnectorAccountIdentifierOut
    {
        public byte Version;
        public int BrokerID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 100)] public string AccountID;
        public int AccountIDLength;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 100)] public string SubAccountID;
        public int SubAccountIDLength;
        public long Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TConnectorTradingMessageResult
    {
        public byte Version;
        public int BrokerID;
        public TConnectorOrderIdentifier OrderID;
        public long MessageID;
        public byte ResultCode;
        [MarshalAs(UnmanagedType.LPWStr)] public string Message;
        public int MessageLength;
    }

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate void TStateCallback(int connStateType, int result);

    // TAssetID legado (ticker/bolsa/feed) recebido por valor no callback V2.
    [StructLayout(LayoutKind.Sequential)]
    public struct TAssetID
    {
        public IntPtr Ticker;
        public IntPtr Bolsa;
        public int Feed;
    }

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate void TOrderChangeV2Callback(
        TAssetID assetId,
        int brokerId,
        int quantity,
        int tradedQuantity,
        int leavesQuantity,
        int side,
        int validity,
        double price,
        double stopPrice,
        double avgPrice,
        long profitId,
        [MarshalAs(UnmanagedType.LPWStr)] string orderType,
        [MarshalAs(UnmanagedType.LPWStr)] string account,
        [MarshalAs(UnmanagedType.LPWStr)] string holder,
        [MarshalAs(UnmanagedType.LPWStr)] string clOrdId,
        [MarshalAs(UnmanagedType.LPWStr)] string status,
        [MarshalAs(UnmanagedType.LPWStr)] string lastUpdate,
        [MarshalAs(UnmanagedType.LPWStr)] string closeDate,
        [MarshalAs(UnmanagedType.LPWStr)] string validityDate,
        [MarshalAs(UnmanagedType.LPWStr)] string textMessage);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate void TTradingMessageResultCallback(ref TConnectorTradingMessageResult result);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TInitializeLoginCallback(
        [MarshalAs(UnmanagedType.LPWStr)] string activationKey,
        [MarshalAs(UnmanagedType.LPWStr)] string user,
        [MarshalAs(UnmanagedType.LPWStr)] string password,
        TStateCallback stateCallback,
        IntPtr historyCallback,
        TOrderChangeV2Callback orderChangeCallback,
        IntPtr accountCallback,
        IntPtr newTradeCallback,
        IntPtr dailyCallback,
        IntPtr priceBookCallback,
        IntPtr offerBookCallback,
        IntPtr historyTradeCallback,
        IntPtr progressCallback,
        IntPtr tinyBookCallback);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TFinalizeCallback();

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TSetTradingMessageResultCallback(TTradingMessageResultCallback callback);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TSetOrderChangeCallbackV2(TOrderChangeV2Callback callback);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TGetAccountCountCallback();

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TGetAccountsCallback(int a, int b, int count, [Out] TConnectorAccountIdentifierOut[] accounts);

    // SendOrder(TConnectorSendOrder*) -> int64: LocalOrderID (> 0) em sucesso, codigo NL_* negativo em erro.
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate long TSendOrderCallback(ref TConnectorSendOrder order);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    public delegate int TSendCancelOrderV2Callback(ref TConnectorCancelOrder cancel);

    // Eventos enfileirados pelos callbacks (nunca bloqueiam a ConnectorThread).
    public class RealDllEvent
    {
        public string Kind; // state | order | message
        public int Domain;
        public int Result;
        public long LocalOrderId;
        public int TradedQty;
        public int Quantity;
        public double Price;
        public double AvgPrice;
        public string Status;
        public string Text;
        public int ResultCode;
    }

    /// <summary>
    /// Carrega ProfitDLL64.dll/ProfitDLL.dll dinamicamente (LoadLibrary) para
    /// que a ausencia da DLL seja apenas um estado ("dll_loaded=false") e nunca
    /// um crash do bridge.
    /// </summary>
    public class ProfitDllClient : IDisposable
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibraryW(string path);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true, ExactSpelling = true)]
        static extern IntPtr GetProcAddress(IntPtr module, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool FreeLibrary(IntPtr module);

        readonly object gate = new object();
        readonly ConcurrentQueue<RealDllEvent> events = new ConcurrentQueue<RealDllEvent>();

        IntPtr module;
        TInitializeLoginCallback fnInit;
        TFinalizeCallback fnFinalize;
        TSendOrderCallback fnSendOrder;
        TSendCancelOrderV2Callback fnCancelOrder;
        TGetAccountCountCallback fnAccountCount;
        TGetAccountsCallback fnAccounts;

        // Delegates mantidos vivos enquanto a DLL estiver carregada.
        TStateCallback stateCallback;
        TOrderChangeV2Callback orderCallback;
        TTradingMessageResultCallback messageCallback;

        // Configuracao (nunca logada).
        string activationKey = "";
        string user = "";
        string password = "";
        string routingPassword = "";

        // Estado de conexao.
        bool initialized;
        bool loginConnected;
        bool routingConnected;
        bool brokerConnected;
        bool marketConnected;
        bool marketLoginValid;
        string lastMessage = "";
        string loadedPath = "";

        public bool DllLoaded { get { return module != IntPtr.Zero; } }
        public bool Initialized { get { lock (gate) return initialized; } }
        public bool LoginConnected { get { lock (gate) return loginConnected; } }
        public bool RoutingConnected { get { lock (gate) return routingConnected; } }
        public bool BrokerConnected { get { lock (gate) return brokerConnected; } }
        public bool MarketConnected { get { lock (gate) return marketConnected; } }
        public bool MarketLoginValid { get { lock (gate) return marketLoginValid; } }
        public string LoadedPath { get { return loadedPath; } }
        public string LastMessage { get { lock (gate) return lastMessage; } }
        public string RoutingPassword { get { return routingPassword; } }

        public bool ReadyToRoute
        {
            get
            {
                lock (gate) return module != IntPtr.Zero && initialized && loginConnected && routingConnected && brokerConnected;
            }
        }

        public void SetCredentials(string key, string login, string pass, string routingPass)
        {
            activationKey = key ?? "";
            user = login ?? "";
            password = pass ?? "";
            routingPassword = routingPass ?? "";
        }

        /// <summary>Procura e carrega a DLL. Retorna true se carregou.</summary>
        public bool LoadDll(string explicitPath, out string error)
        {
            error = null;
            if (module != IntPtr.Zero) return true;
            var candidates = new List<string>();
            if (!string.IsNullOrEmpty(explicitPath))
            {
                candidates.Add(explicitPath);
            }
            else
            {
                string envPath = Environment.GetEnvironmentVariable("PROFITDLL_PATH");
                if (!string.IsNullOrEmpty(envPath)) candidates.Add(envPath);
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                candidates.Add(Path.Combine(baseDir, "ProfitDLL64.dll"));
                candidates.Add(Path.Combine(baseDir, "ProfitDLL.dll"));
            }
            string[] bareNames = new string[] { "ProfitDLL64.dll", "ProfitDLL.dll" };
            var tried = new List<string>();
            foreach (string candidate in candidates)
            {
                tried.Add(candidate);
                if (candidate.IndexOf(Path.DirectorySeparatorChar) >= 0 && !File.Exists(candidate)) continue;
                IntPtr handle = LoadLibraryW(candidate);
                if (handle != IntPtr.Zero)
                {
                    if (Bind(handle, out error))
                    {
                        module = handle;
                        loadedPath = candidate;
                        return true;
                    }
                    FreeLibrary(handle);
                    return false;
                }
            }
            foreach (string bare in bareNames)
            {
                IntPtr handle = LoadLibraryW(bare);
                if (handle != IntPtr.Zero)
                {
                    if (Bind(handle, out error))
                    {
                        module = handle;
                        loadedPath = bare + " (PATH)";
                        return true;
                    }
                    FreeLibrary(handle);
                    return false;
                }
            }
            error = "ProfitDLL64.dll/ProfitDLL.dll nao encontrada (coloque a DLL em tools\\profit-rtd-bridge\\bin ou defina B3_PROFIT_DLL_PATH).";
            return false;
        }

        bool Bind(IntPtr handle, out string error)
        {
            error = null;
            try
            {
                fnInit = GetDelegate<TInitializeLoginCallback>(handle, "DLLInitializeLogin");
                fnFinalize = GetDelegate<TFinalizeCallback>(handle, "DLLFinalize");
                fnSendOrder = GetDelegate<TSendOrderCallback>(handle, "SendOrder");
                fnCancelOrder = GetDelegate<TSendCancelOrderV2Callback>(handle, "SendCancelOrderV2");
                fnAccountCount = GetDelegate<TGetAccountCountCallback>(handle, "GetAccountCount");
                fnAccounts = GetDelegate<TGetAccountsCallback>(handle, "GetAccounts");
            }
            catch (Exception ex)
            {
                error = "ProfitDLL sem os simbolos esperados: " + ex.Message;
                return false;
            }
            // Callbacks opcionais: registrados depois do login, quando existirem.
            return true;
        }

        static T GetDelegate<T>(IntPtr handle, string name) where T : class
        {
            IntPtr ptr = GetProcAddress(handle, name);
            if (ptr == IntPtr.Zero) throw new MissingMethodException(name);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(ptr, typeof(T));
        }

        static bool TryOptional(IntPtr handle, string name, Action<IntPtr> use)
        {
            IntPtr ptr = GetProcAddress(handle, name);
            if (ptr == IntPtr.Zero) return false;
            try { use(ptr); return true; } catch { return false; }
        }

        /// <summary>Inicializa login/roteamento. Retorna 0 em sucesso ou o codigo NL_*.</summary>
        public int Initialize()
        {
            if (module == IntPtr.Zero) return -2147483646;
            lock (gate)
            {
                if (initialized) return 0;
                stateCallback = new TStateCallback(OnState);
                orderCallback = new TOrderChangeV2Callback(OnOrderChange);
                messageCallback = new TTradingMessageResultCallback(OnTradingMessage);
                int code = fnInit(
                    activationKey, user, password,
                    stateCallback, IntPtr.Zero, orderCallback,
                    IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
                    IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
                    IntPtr.Zero, IntPtr.Zero);
                if (code == 0)
                {
                    initialized = true;
                    // Registra callbacks de mensagens/ordens quando exportados.
                    try
                    {
                        TryOptional(module, "SetTradingMessageResultCallback", delegate(IntPtr p)
                        {
                            var set = (TSetTradingMessageResultCallback)Marshal.GetDelegateForFunctionPointer(p, typeof(TSetTradingMessageResultCallback));
                            set(messageCallback);
                        });
                    }
                    catch { }
                    try
                    {
                        TryOptional(module, "SetOrderChangeCallbackV2", delegate(IntPtr p)
                        {
                            var set = (TSetOrderChangeCallbackV2)Marshal.GetDelegateForFunctionPointer(p, typeof(TSetOrderChangeCallbackV2));
                            set(orderCallback);
                        });
                    }
                    catch { }
                }
                return code;
            }
        }

        public static string ErrorText(int code)
        {
            switch (code)
            {
                case 0: return "OK";
                case -2147483646: return "ProfitDLL nao inicializada (NL_NOT_INITIALIZED)";
                case -2147483645: return "argumentos invalidos (NL_INVALID_ARGS)";
                case -2147483644: return "aguardando servidor (NL_WAITING_SERVER)";
                case -2147483643: return "sem login (NL_NO_LOGIN)";
                case -2147483638: return "conta sem permissao de roteamento (NL_MARKET_ONLY)";
                case -2147483630: return "licenca nao permite roteamento (NL_LICENSE_NOT_ALLOWED)";
                case -2147483617: return "ativo invalido (NL_INVALID_TICKER)";
                default: return "codigo " + code.ToString(CultureInfo.InvariantCulture);
            }
        }

        // ---- Callbacks (ConnectorThread): apenas enfileiram ----
        void OnState(int domain, int result)
        {
            events.Enqueue(new RealDllEvent { Kind = "state", Domain = domain, Result = result });
        }

        void OnOrderChange(
            TAssetID assetId, int brokerId, int quantity, int tradedQuantity, int leavesQuantity,
            int side, int validity, double price, double stopPrice, double avgPrice, long profitId,
            string orderType, string account, string holder, string clOrdId, string status,
            string lastUpdate, string closeDate, string validityDate, string textMessage)
        {
            events.Enqueue(new RealDllEvent
            {
                Kind = "order",
                LocalOrderId = profitId,
                Quantity = quantity,
                TradedQty = tradedQuantity,
                Price = price,
                AvgPrice = avgPrice,
                Status = status ?? "",
                Text = textMessage ?? ""
            });
        }

        void OnTradingMessage(ref TConnectorTradingMessageResult result)
        {
            try
            {
                events.Enqueue(new RealDllEvent
                {
                    Kind = "message",
                    LocalOrderId = result.OrderID.LocalOrderID,
                    ResultCode = result.ResultCode,
                    Text = result.Message ?? ""
                });
            }
            catch { }
        }

        /// <summary>Processa os eventos enfileirados na thread do bridge e atualiza o estado.</summary>
        public void DrainEvents(Action<RealDllEvent> onOrder, Action<RealDllEvent> onMessage, Action onStateChange)
        {
            RealDllEvent ev;
            while (events.TryDequeue(out ev))
            {
                if (ev.Kind == "state")
                {
                    bool changed = false;
                    lock (gate)
                    {
                        if (ev.Domain == 0) // LOGIN
                        {
                            loginConnected = ev.Result == 0;
                            changed = true;
                            if (ev.Result == 0) lastMessage = "Login conectado.";
                            else if (ev.Result == 1) lastMessage = "Login invalido (confira usuario/chave).";
                            else if (ev.Result == 2) lastMessage = "Senha de login invalida.";
                            else if (ev.Result == 3) lastMessage = "Senha de login bloqueada.";
                            else if (ev.Result == 4) lastMessage = "Senha de login expirada.";
                            else lastMessage = "Falha no login da ProfitDLL (codigo " + ev.Result + ").";
                        }
                        else if (ev.Domain == 1) // ROUTING
                        {
                            routingConnected = ev.Result == 2 || ev.Result == 5;
                            brokerConnected = ev.Result == 5;
                            changed = true;
                            if (ev.Result == 5) lastMessage = "Roteamento conectado a corretora.";
                            else if (ev.Result == 2) lastMessage = "Conectado ao servidor de roteamento; aguardando corretora.";
                            else if (ev.Result == 3) lastMessage = "Corretora desconectada no roteamento.";
                            else if (ev.Result == 4) lastMessage = "Conectando a corretora...";
                            else if (ev.Result == 1) lastMessage = "Conectando ao roteamento...";
                            else lastMessage = "Roteamento desconectado.";
                        }
                        else if (ev.Domain == 2) // MARKET_DATA
                        {
                            marketConnected = ev.Result == 4;
                            changed = true;
                        }
                        else if (ev.Domain == 3) // MARKET_LOGIN
                        {
                            marketLoginValid = ev.Result == 0;
                            changed = true;
                        }
                    }
                    if (changed && onStateChange != null) onStateChange();
                }
                else if (ev.Kind == "order")
                {
                    if (onOrder != null) onOrder(ev);
                }
                else if (ev.Kind == "message")
                {
                    if (onMessage != null) onMessage(ev);
                }
            }
        }

        public List<TConnectorAccountIdentifierOut> GetAccounts()
        {
            var list = new List<TConnectorAccountIdentifierOut>();
            if (module == IntPtr.Zero || fnAccountCount == null || fnAccounts == null) return list;
            try
            {
                int count = fnAccountCount();
                if (count <= 0) return list;
                if (count > 50) count = 50;
                var arr = new TConnectorAccountIdentifierOut[count];
                int got = fnAccounts(0, 0, count, arr);
                if (got <= 0) return list;
                for (int i = 0; i < got && i < arr.Length; i++)
                {
                    var item = arr[i];
                    item.AccountID = (item.AccountID ?? "").Trim();
                    item.SubAccountID = (item.SubAccountID ?? "").Trim();
                    list.Add(item);
                }
            }
            catch { }
            return list;
        }

        /// <summary>Envia ordem a mercado/limitada. Retorna o localOrderId (>0) ou lanca excecao com o codigo.</summary>
        public long SendOrder(string ticker, string account, int brokerId, int orderType, int orderSide, double price, long quantity)
        {
            if (!ReadyToRoute) throw new InvalidOperationException("ProfitDLL sem roteamento ativo.");
            var order = new TConnectorSendOrder();
            order.Version = 1;
            order.AccountID = new TConnectorAccountIdentifier
            {
                Version = 0,
                BrokerID = brokerId,
                AccountID = account,
                SubAccountID = "",
                Reserved = 0
            };
            order.AssetID = new TConnectorAssetIdentifier
            {
                Version = 0,
                Ticker = ticker,
                Exchange = "F",
                FeedType = 0
            };
            order.Password = routingPassword;
            order.OrderType = (byte)orderType;
            order.OrderSide = (byte)orderSide;
            order.Price = price;
            order.StopPrice = -1.0;
            order.Quantity = quantity;
            order.MessageID = -1;
            long localOrderId = fnSendOrder(ref order);
            if (localOrderId <= 0)
            {
                int errCode = localOrderId >= int.MinValue && localOrderId <= int.MaxValue ? (int)localOrderId : int.MinValue;
                throw new InvalidOperationException("SendOrder falhou: " + ErrorText(errCode));
            }
            return localOrderId;
        }

        /// <summary>Solicita cancelamento de uma ordem pelo ID local. Retorna 0 em sucesso ou codigo NL_*.</summary>
        public int CancelOrder(string account, int brokerId, long localOrderId, string clOrderId)
        {
            if (!ReadyToRoute) return -2147483646;
            var cancel = new TConnectorCancelOrder();
            cancel.Version = 0;
            cancel.AccountID = new TConnectorAccountIdentifier
            {
                Version = 0,
                BrokerID = brokerId,
                AccountID = account,
                SubAccountID = "",
                Reserved = 0
            };
            cancel.OrderID = new TConnectorOrderIdentifier
            {
                Version = 0,
                LocalOrderID = localOrderId,
                ClOrderID = string.IsNullOrEmpty(clOrderId) ? null : clOrderId
            };
            cancel.Password = routingPassword;
            cancel.MessageID = -1;
            try
            {
                return fnCancelOrder(ref cancel);
            }
            catch (Exception ex)
            {
                Log.Write("CancelOrder excecao: " + ex.Message);
                return -2147483645;
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                if (module == IntPtr.Zero) return;
                try
                {
                    if (initialized && fnFinalize != null) fnFinalize();
                }
                catch { }
                initialized = false;
                loginConnected = false;
                routingConnected = false;
                brokerConnected = false;
                marketConnected = false;
                try { FreeLibrary(module); } catch { }
                module = IntPtr.Zero;
                fnInit = null;
                fnFinalize = null;
                fnSendOrder = null;
                fnCancelOrder = null;
                fnAccountCount = null;
                fnAccounts = null;
                stateCallback = null;
                orderCallback = null;
                messageCallback = null;
            }
        }
    }

    // ------------------------------------------------------------------
    // Engine de ordens reais: heartbeat em b3_bridge_status + fila
    // b3_real_orders (pending_send -> sending -> sent; cancel_pending ->
    // canceling; callbacks -> filled/partially_filled/canceled/rejected).
    // ------------------------------------------------------------------
    public class RealOrderEngine : IDisposable
    {
        readonly Dictionary<string, string> cfg;
        readonly SupabaseRest rest;
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly ProfitDllClient client = new ProfitDllClient();
        readonly bool enabled;
        readonly bool uploadEnabled;
        readonly string dllPath;
        readonly string configuredAccount;
        readonly int configuredBrokerId;

        DateTime nextHeartbeatUtc = DateTime.MinValue;
        DateTime nextQueuePollUtc = DateTime.MinValue;
        DateTime nextStaleCheckUtc = DateTime.MinValue;
        DateTime nextInitRetryUtc = DateTime.MinValue;
        DateTime nextStatusRetryUtc = DateTime.MinValue;
        DateTime nextStatusWarnUtc = DateTime.MinValue;
        bool statusTableMissing;
        string initError = "";
        bool credentialsComplete;
        List<TConnectorAccountIdentifierOut> accounts = new List<TConnectorAccountIdentifierOut>();
        readonly Dictionary<string, DateTime> lastCancelTryUtc = new Dictionary<string, DateTime>();
        readonly Dictionary<long, string> lastOrderSig = new Dictionary<long, string>();

        public RealOrderEngine(Dictionary<string, string> cfg, SupabaseRest rest)
        {
            this.cfg = cfg;
            this.rest = rest;
            uploadEnabled = rest != null && rest.Configured;
            string flag = Cfg.Get(cfg, "B3_REAL_TRADING", "").Trim();
            enabled = flag == "1" || flag.Equals("true", StringComparison.OrdinalIgnoreCase) || flag.Equals("yes", StringComparison.OrdinalIgnoreCase);
            dllPath = Cfg.Get(cfg, "B3_PROFIT_DLL_PATH", "").Trim();
            configuredAccount = Cfg.Get(cfg, "B3_PROFIT_ACCOUNT", "").Trim();
            int broker;
            configuredBrokerId = int.TryParse(Cfg.Get(cfg, "B3_PROFIT_BROKER_ID", ""), out broker) ? broker : 0;
            string key = Cfg.Get(cfg, "B3_PROFIT_DLL_KEY", "").Trim();
            string user = Cfg.Get(cfg, "B3_PROFIT_USER", "").Trim();
            string pass = Cfg.Get(cfg, "B3_PROFIT_PASSWORD", "");
            string routing = Cfg.Get(cfg, "B3_PROFIT_ROUTING_PASSWORD", "");
            credentialsComplete = key.Length > 0 && user.Length > 0 && pass.Length > 0 && routing.Length > 0;
            client.SetCredentials(key, user, pass, routing);
        }

        public bool Enabled { get { return enabled; } }

        /// <summary>Chamado uma vez ao iniciar o bridge. Sem B3_REAL_TRADING=true nada e inicializado.</summary>
        public void Start()
        {
            if (!enabled)
            {
                Log.Write("Ordens reais B3 DESLIGADAS (B3_REAL_TRADING != true). Nenhuma ordem sera enviada.");
                return;
            }
            Log.Write("Ordens reais B3 LIGADAS no bridge (B3_REAL_TRADING=true). Envio somente pela fila b3_real_orders confirmada no app.");
            if (!credentialsComplete)
            {
                initError = "Credenciais ProfitDLL incompletas no bridge.env (B3_PROFIT_DLL_KEY/USER/PASSWORD/ROUTING_PASSWORD).";
                Log.Write("Ordens reais: " + initError);
                return;
            }
            TryInitialize(true);
        }

        void TryInitialize(bool force)
        {
            if (!enabled) return;
            if (!force && DateTime.UtcNow < nextInitRetryUtc) return;
            nextInitRetryUtc = DateTime.UtcNow.AddSeconds(60);
            if (!credentialsComplete)
            {
                initError = "Credenciais ProfitDLL incompletas no bridge.env.";
                return;
            }
            if (!client.DllLoaded)
            {
                string loadError;
                if (!client.LoadDll(dllPath, out loadError))
                {
                    initError = loadError;
                    Log.Write("Ordens reais: " + loadError);
                    return;
                }
                Log.Write("ProfitDLL carregada de " + client.LoadedPath + ".");
            }
            int code = client.Initialize();
            if (code != 0)
            {
                initError = "DLLInitializeLogin falhou: " + ProfitDllClient.ErrorText(code);
                Log.Write("Ordens reais: " + initError);
                return;
            }
            initError = "";
            Log.Write("ProfitDLL inicializada; aguardando login/roteamento.");
        }

        string ResolveAccount(out int brokerId)
        {
            brokerId = configuredBrokerId;
            if (accounts.Count == 0) RefreshAccounts();
            if (configuredAccount.Length > 0)
            {
                foreach (var acc in accounts)
                {
                    if (string.Equals(acc.AccountID, configuredAccount, StringComparison.OrdinalIgnoreCase)
                        && (configuredBrokerId <= 0 || acc.BrokerID == configuredBrokerId))
                    {
                        brokerId = acc.BrokerID;
                        return acc.AccountID;
                    }
                }
                if (configuredBrokerId > 0) return configuredAccount;
                if (accounts.Count > 0) brokerId = accounts[0].BrokerID;
                return configuredAccount;
            }
            if (accounts.Count > 0)
            {
                brokerId = configuredBrokerId > 0 ? configuredBrokerId : accounts[0].BrokerID;
                return accounts[0].AccountID;
            }
            return "";
        }

        void RefreshAccounts()
        {
            if (!client.ReadyToRoute) return;
            var list = client.GetAccounts();
            if (list.Count > 0) accounts = list;
        }

        string StatusMessage()
        {
            if (!enabled) return "Ordens reais desligadas (defina B3_REAL_TRADING=true no bridge.env para habilitar).";
            if (initError.Length > 0) return Truncate(initError, 300);
            if (!client.DllLoaded) return "ProfitDLL.dll ausente.";
            if (!client.Initialized) return "ProfitDLL nao inicializada.";
            if (!client.LoginConnected) return Truncate(client.LastMessage.Length > 0 ? client.LastMessage : "Aguardando login da ProfitDLL...", 300);
            if (!client.BrokerConnected) return Truncate(client.LastMessage.Length > 0 ? client.LastMessage : "Aguardando roteamento/corretora...", 300);
            if (client.LastMessage.Length > 0 && client.LastMessage.IndexOf("conectado", StringComparison.OrdinalIgnoreCase) >= 0)
                return Truncate("Pronto: " + client.LastMessage, 300);
            return "Pronto para rotear ordens.";
        }

        /// <summary>Heartbeat em b3_bridge_status (id=1), sem segredos. Throttled a cada 10 s.</summary>
        public void UploadStatus(bool force)
        {
            if (!uploadEnabled) return;
            DateTime now = DateTime.UtcNow;
            if (!force && now < nextHeartbeatUtc) return;
            if (!force && now < nextStatusRetryUtc) return;
            nextHeartbeatUtc = now.AddSeconds(10);
            try
            {
                bool ready = client.ReadyToRoute;
                if (ready && accounts.Count == 0) RefreshAccounts();
                var rows = new List<Dictionary<string, object>>();
                foreach (var acc in accounts)
                {
                    var item = new Dictionary<string, object>();
                    item["brokerId"] = acc.BrokerID;
                    item["accountId"] = acc.AccountID ?? "";
                    item["subAccountId"] = acc.SubAccountID ?? "";
                    rows.Add(item);
                }
                var row = new Dictionary<string, object>();
                row["id"] = 1;
                row["real_trading_enabled"] = enabled;
                row["dll_loaded"] = client.DllLoaded;
                row["dll_connected"] = client.LoginConnected;
                row["broker_connected"] = client.BrokerConnected;
                row["market_connected"] = client.MarketConnected;
                row["routing_activated"] = client.RoutingConnected;
                row["message"] = StatusMessage();
                row["accounts"] = rows;
                rest.Send("POST", "/rest/v1/b3_bridge_status?on_conflict=id", json.Serialize(row), "resolution=merge-duplicates,return=minimal");
                nextStatusRetryUtc = DateTime.MinValue;
                if (statusTableMissing)
                {
                    statusTableMissing = false;
                    Log.Write("b3_bridge_status voltou a responder; heartbeat de ordens reais ativo.");
                }
            }
            catch (Exception ex)
            {
                string msg = ex.Message ?? "";
                bool missing = msg.IndexOf("-> 404", StringComparison.Ordinal) >= 0
                    || msg.IndexOf("PGRST205", StringComparison.OrdinalIgnoreCase) >= 0
                    || msg.IndexOf("42P01", StringComparison.OrdinalIgnoreCase) >= 0;
                if (missing)
                {
                    // Migration 20261227130000_b3_real_orders.sql ainda nao aplicada:
                    // nao adianta repetir a cada 10 s. Cotacoes e candles seguem normais.
                    statusTableMissing = true;
                    nextStatusRetryUtc = now.AddMinutes(5);
                    if (force || now >= nextStatusWarnUtc)
                    {
                        Log.Write("b3_bridge_status indisponivel (migration 20261227130000_b3_real_orders.sql pendente?). " +
                                  "Heartbeat de ordens reais pausado por 5 min; cotacoes e candles continuam sendo gravados.");
                        nextStatusWarnUtc = now.AddHours(1);
                    }
                }
                else
                {
                    nextStatusRetryUtc = now.AddSeconds(60);
                    Log.Write("Falha ao gravar b3_bridge_status: " + msg);
                }
            }
        }

        /// <summary>Chamado a cada volta do loop do bridge (nunca na ConnectorThread).</summary>
        public void Tick()
        {
            if (enabled)
            {
                if (!client.Initialized && nextInitRetryUtc != DateTime.MinValue && DateTime.UtcNow >= nextInitRetryUtc)
                {
                    TryInitialize(false);
                }
                client.DrainEvents(OnDllOrder, OnDllMessage, delegate { nextHeartbeatUtc = DateTime.MinValue; });
                if (client.ReadyToRoute && accounts.Count == 0)
                {
                    RefreshAccounts();
                    nextHeartbeatUtc = DateTime.MinValue;
                }
            }
            UploadStatus(false);
            if (!enabled || !client.ReadyToRoute) return;
            DateTime now = DateTime.UtcNow;
            if (now >= nextQueuePollUtc)
            {
                nextQueuePollUtc = now.AddSeconds(3);
                ProcessPendingOrders();
                ProcessCancelRequests();
            }
            if (now >= nextStaleCheckUtc)
            {
                nextStaleCheckUtc = now.AddSeconds(20);
                ExpireStuckSending();
            }
        }

        // ---- Leitura da fila ----
        List<Dictionary<string, object>> SelectRows(string query)
        {
            string body = rest.Send("GET", "/rest/v1/b3_real_orders?" + query, null, null);
            var list = new List<Dictionary<string, object>>();
            var arr = json.DeserializeObject(body) as object[];
            if (arr == null) return list;
            foreach (object item in arr)
            {
                var row = item as Dictionary<string, object>;
                if (row != null) list.Add(row);
            }
            return list;
        }

        string Str(Dictionary<string, object> row, string key)
        {
            object v;
            if (!row.TryGetValue(key, out v) || v == null) return "";
            return Convert.ToString(v, CultureInfo.InvariantCulture);
        }

        decimal Dec(Dictionary<string, object> row, string key)
        {
            object v;
            if (!row.TryGetValue(key, out v) || v == null) return 0m;
            decimal d;
            return Cfg.TryDec(v, out d) ? d : 0m;
        }

        long Long(Dictionary<string, object> row, string key)
        {
            object v;
            if (!row.TryGetValue(key, out v) || v == null) return 0;
            try { return Convert.ToInt64(v, CultureInfo.InvariantCulture); } catch { return 0; }
        }

        void PatchOrder(string id, string extraFilter, Dictionary<string, object> fields)
        {
            string query = "/rest/v1/b3_real_orders?id=eq." + Uri.EscapeDataString(id) + "&mode=eq.profitdll";
            if (!string.IsNullOrEmpty(extraFilter)) query += "&" + extraFilter;
            rest.Send("PATCH", query, json.Serialize(fields), "return=minimal");
        }

        bool Claim(string id, string fromStatus, string toStatus)
        {
            var fields = new Dictionary<string, object>();
            fields["status"] = toStatus;
            string query = "/rest/v1/b3_real_orders?id=eq." + Uri.EscapeDataString(id) + "&status=eq." + fromStatus + "&mode=eq.profitdll";
            string body = rest.Send("PATCH", query, json.Serialize(fields), "return=representation");
            var arr = json.DeserializeObject(body) as object[];
            return arr != null && arr.Length > 0;
        }

        // ---- Gates reaplicados no bridge antes do envio ----
        static bool RealSessionOpen(DateTime brtNow)
        {
            DayOfWeek d = brtNow.DayOfWeek;
            if (d == DayOfWeek.Saturday || d == DayOfWeek.Sunday) return false;
            string day = brtNow.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            if (Cfg.IsHoliday(day)) return false;
            int minutes = brtNow.Hour * 60 + brtNow.Minute;
            int start = Cfg.IsLateOpen(day) ? 13 * 60 : 9 * 60;
            // O servidor so aceita ordens entre 09:00 (13:00 em Cinzas) e 17:50 BRT.
            return minutes >= start && minutes <= 17 * 60 + 50;
        }

        string ValidateOrderRow(Dictionary<string, object> row, DateTime nowUtc)
        {
            string asset = Str(row, "asset").ToUpperInvariant();
            string symbol = Str(row, "symbol").ToUpperInvariant();
            string side = Str(row, "side").ToUpperInvariant();
            string orderType = Str(row, "order_type").ToUpperInvariant();
            decimal entry = Dec(row, "entry_price");
            decimal stop = Dec(row, "stop_loss");
            decimal capital = Dec(row, "capital_brl");
            long contracts = Long(row, "contracts");
            if (contracts != 1) return "Bridge recusou: contratos diferentes de 1.";
            if (asset != "WIN" && asset != "WDO") return "Bridge recusou: ativo invalido.";
            if (!symbol.StartsWith(asset, StringComparison.Ordinal) || symbol.Length < 6) return "Bridge recusou: simbolo invalido.";
            if (side != "BUY" && side != "SELL") return "Bridge recusou: lado invalido.";
            if (orderType != "LIMIT" && orderType != "MARKET") return "Bridge recusou: tipo de ordem invalido.";
            if (entry <= 0m || stop <= 0m) return "Bridge recusou: entrada/stop invalidos.";
            if (side == "BUY" && stop >= entry) return "Bridge recusou: stop acima da entrada em compra.";
            if (side == "SELL" && stop <= entry) return "Bridge recusou: stop abaixo da entrada em venda.";
            decimal stopPct = Math.Abs(entry - stop) / entry;
            if (stopPct > 0.005m) return "Bridge recusou: stop acima de 0,5% do preco.";
            decimal pointValue = asset == "WIN" ? 0.2m : 10m;
            decimal risk = Math.Abs(entry - stop) * pointValue;
            if (capital < 100m || capital > 10000000m) return "Bridge recusou: capital fora da faixa.";
            if (risk > Math.Round(capital * 0.005m, 2) + 0.000001m) return "Bridge recusou: risco acima de 0,5% do capital.";
            if (Str(row, "confirmed_by_user") != "True" && Str(row, "confirmed_by_user") != "true") return "Bridge recusou: ordem sem confirmacao do usuario.";
            if (!RealSessionOpen(Cfg.BrtNow(nowUtc))) return "Bridge recusou: fora do pregao (09:00-17:50 BRT).";
            return null;
        }

        void ProcessPendingOrders()
        {
            List<Dictionary<string, object>> rows;
            try
            {
                rows = SelectRows("select=*&mode=eq.profitdll&status=eq.pending_send&order=created_at.asc&limit=3");
            }
            catch (Exception ex)
            {
                Log.Write("Fila de ordens reais indisponivel: " + ex.Message);
                return;
            }
            foreach (var row in rows)
            {
                string id = Str(row, "id");
                if (id.Length == 0) continue;
                try
                {
                    // Claim atomico: somente um bridge consegue passar pending_send -> sending.
                    if (!Claim(id, "pending_send", "sending")) continue;

                    string reject = ValidateOrderRow(row, DateTime.UtcNow);
                    if (reject != null)
                    {
                        var failFields = new Dictionary<string, object>();
                        failFields["status"] = "failed";
                        failFields["broker_message"] = Truncate(reject, 300);
                        PatchOrder(id, "status=eq.sending", failFields);
                        Log.Write("Ordem " + id + " recusada no bridge: " + reject);
                        continue;
                    }

                    int brokerId;
                    string account = ResolveAccount(out brokerId);
                    if (account.Length == 0)
                    {
                        var noAcc = new Dictionary<string, object>();
                        noAcc["status"] = "failed";
                        noAcc["broker_message"] = "Conta de roteamento nao encontrada na ProfitDLL (B3_PROFIT_ACCOUNT/B3_PROFIT_BROKER_ID).";
                        PatchOrder(id, "status=eq.sending", noAcc);
                        continue;
                    }

                    int orderTypeCode = Str(row, "order_type").ToUpperInvariant() == "MARKET" ? 1 : 2;
                    int sideCode = Str(row, "side").ToUpperInvariant() == "BUY" ? 1 : 2;
                    double price = (double)Dec(row, "entry_price");
                    long localId;
                    try
                    {
                        localId = client.SendOrder(Str(row, "symbol"), account, brokerId, orderTypeCode, sideCode, price, 1);
                    }
                    catch (Exception ex)
                    {
                        var sendFail = new Dictionary<string, object>();
                        sendFail["status"] = "failed";
                        sendFail["broker_message"] = Truncate("Falha no envio: " + ex.Message, 300);
                        PatchOrder(id, "status=eq.sending", sendFail);
                        Log.Write("Falha ao enviar ordem " + id + ": " + ex.Message);
                        continue;
                    }

                    var sentFields = new Dictionary<string, object>();
                    sentFields["status"] = "sent";
                    sentFields["local_order_id"] = localId;
                    sentFields["sent_at"] = Cfg.Iso(DateTime.UtcNow);
                    sentFields["broker_message"] = "Enviada a corretora pela ProfitDLL; aguardando confirmacao.";
                    PatchOrder(id, "status=eq.sending", sentFields);
                    Log.Write("Ordem real " + id + " enviada: " + Str(row, "side") + " 1 " + Str(row, "symbol") +
                              " @ " + price.ToString(CultureInfo.InvariantCulture) + " (localOrderId=" + localId + ")");
                }
                catch (Exception ex)
                {
                    Log.Write("Erro ao processar ordem real " + id + ": " + ex.Message);
                }
            }
        }

        void ProcessCancelRequests()
        {
            List<Dictionary<string, object>> rows;
            try
            {
                rows = SelectRows("select=*&mode=eq.profitdll&status=in.(cancel_pending,canceling)&limit=5");
            }
            catch (Exception ex)
            {
                Log.Write("Fila de cancelamentos indisponivel: " + ex.Message);
                return;
            }
            foreach (var row in rows)
            {
                string id = Str(row, "id");
                string status = Str(row, "status");
                long localId = Long(row, "local_order_id");
                if (id.Length == 0 || localId <= 0) continue;
                try
                {
                    if (status == "cancel_pending")
                    {
                        if (!Claim(id, "cancel_pending", "canceling")) continue;
                    }
                    else
                    {
                        // canceling: so repete o pedido se a ultima tentativa foi ha mais de 20 s.
                        DateTime last;
                        if (lastCancelTryUtc.TryGetValue(id, out last) && (DateTime.UtcNow - last).TotalSeconds < 20) continue;
                    }
                    int brokerId;
                    string account = ResolveAccount(out brokerId);
                    if (account.Length == 0) continue;
                    lastCancelTryUtc[id] = DateTime.UtcNow;
                    string clOrdId = Str(row, "cl_order_id");
                    int code = client.CancelOrder(account, brokerId, localId, clOrdId);
                    if (code == 0)
                    {
                        var fields = new Dictionary<string, object>();
                        fields["broker_message"] = "Cancelamento enviado a corretora; aguardando confirmacao.";
                        PatchOrder(id, null, fields);
                        Log.Write("Cancelamento solicitado para ordem " + id + " (localOrderId=" + localId + ").");
                    }
                    else
                    {
                        var fields = new Dictionary<string, object>();
                        fields["status"] = "sent";
                        fields["broker_message"] = Truncate("Falha ao solicitar cancelamento: " + ProfitDllClient.ErrorText(code), 300);
                        PatchOrder(id, "status=in.(cancel_pending,canceling)", fields);
                        Log.Write("Cancelamento falhou para ordem " + id + ": " + ProfitDllClient.ErrorText(code));
                    }
                }
                catch (Exception ex)
                {
                    Log.Write("Erro ao cancelar ordem real " + id + ": " + ex.Message);
                }
            }
        }

        void ExpireStuckSending()
        {
            try
            {
                string cutoff = Cfg.Iso(DateTime.UtcNow.AddSeconds(-90));
                var rows = SelectRows("select=id&mode=eq.profitdll&status=eq.sending&updated_at=lt." + Uri.EscapeDataString(cutoff) + "&limit=5");
                foreach (var row in rows)
                {
                    string id = Str(row, "id");
                    if (id.Length == 0) continue;
                    var fields = new Dictionary<string, object>();
                    fields["status"] = "failed";
                    fields["broker_message"] = "Envio sem confirmacao do bridge (interrompido no meio). Confira no Profit Pro antes de tentar de novo.";
                    PatchOrder(id, "status=eq.sending", fields);
                }
            }
            catch (Exception ex)
            {
                Log.Write("Falha ao limpar envios travados: " + ex.Message);
            }
        }

        // ---- Eventos de callback (convertidos em PATCH na thread do bridge) ----
        void OnDllOrder(RealDllEvent ev)
        {
            try
            {
                long localId = ev.LocalOrderId;
                if (localId <= 0) return;
                bool terminal;
                string mapped = MapOrderStatus(ev.Status, out terminal);
                if (mapped == null) return;
                string sig = mapped + "|" + ev.TradedQty + "|" + ev.AvgPrice.ToString("0.####", CultureInfo.InvariantCulture) + "|" + ev.Text;
                string prev;
                if (lastOrderSig.TryGetValue(localId, out prev) && prev == sig) return;
                lastOrderSig[localId] = sig;

                var rows = SelectRows("select=id,status,filled_quantity,mode&local_order_id=eq." + localId.ToString(CultureInfo.InvariantCulture) + "&limit=1");
                if (rows.Count == 0) return; // ordem nao criada por este app
                var row = rows[0];
                if (Str(row, "mode") != "profitdll") return;
                string id = Str(row, "id");
                string current = Str(row, "status");
                if (current == "closed" || current == "failed") return;

                var fields = new Dictionary<string, object>();
                fields["status"] = mapped;
                int traded = Math.Min(Math.Max(ev.TradedQty, 0), 1);
                if (mapped == "filled")
                {
                    fields["filled_quantity"] = 1;
                    if (ev.AvgPrice > 0) fields["avg_fill_price"] = (decimal)ev.AvgPrice;
                    else if (ev.Price > 0 && Str(row, "avg_fill_price").Length == 0) fields["avg_fill_price"] = (decimal)ev.Price;
                    fields["filled_at"] = Cfg.Iso(DateTime.UtcNow);
                }
                else if (mapped == "partially_filled")
                {
                    fields["filled_quantity"] = traded;
                    if (ev.AvgPrice > 0) fields["avg_fill_price"] = (decimal)ev.AvgPrice;
                }
                else if (mapped == "rejected")
                {
                    fields["filled_quantity"] = 0;
                }
                string text = (ev.Text ?? "").Trim();
                if (text.Length > 0) fields["broker_message"] = Truncate(text, 300);
                else if (mapped == "filled") fields["broker_message"] = "Ordem executada pela corretora.";
                else if (mapped == "canceled") fields["broker_message"] = "Ordem cancelada.";
                else if (mapped == "rejected") fields["broker_message"] = "Ordem rejeitada pela corretora.";
                PatchOrder(id, null, fields);
                Log.Write("Ordem real " + id + " -> " + mapped + " (localOrderId=" + localId + ").");
            }
            catch (Exception ex)
            {
                Log.Write("Falha ao aplicar evento de ordem: " + ex.Message);
            }
        }

        void OnDllMessage(RealDllEvent ev)
        {
            try
            {
                long localId = ev.LocalOrderId;
                if (localId <= 0) return;
                string mapped = null;
                string note = null;
                switch (ev.ResultCode)
                {
                    case 1: mapped = "failed"; note = "ProfitDLL sem conexao no momento do envio."; break;
                    case 3: mapped = "rejected"; note = "Rejeitada na validacao (Mercury)."; break;
                    case 5: mapped = "rejected"; note = "Rejeitada pelo servidor de ordens (Hades)."; break;
                    case 7: mapped = "rejected"; note = "Rejeitada pela corretora."; break;
                    case 9: mapped = "rejected"; note = "Rejeitada pelo mercado (B3)."; break;
                    case 24: mapped = "rejected"; note = "Bloqueada pelo risco da corretora."; break;
                    case 10: note = "Aceita pela corretora; aguardando execucao."; break;
                    default: return;
                }
                var rows = SelectRows("select=id,status,mode&local_order_id=eq." + localId.ToString(CultureInfo.InvariantCulture) + "&limit=1");
                if (rows.Count == 0) return;
                var row = rows[0];
                if (Str(row, "mode") != "profitdll") return;
                string id = Str(row, "id");
                string current = Str(row, "status");
                if (current == "closed" || current == "failed" || current == "rejected" || current == "canceled") return;
                var fields = new Dictionary<string, object>();
                string text = (ev.Text ?? "").Trim();
                string msg = (note ?? "Atualizacao da corretora.") + (text.Length > 0 ? " " + text : "");
                if (mapped == "rejected" || mapped == "failed")
                {
                    // Nao rebaixa ordem que ja foi executada/parcialmente executada.
                    if (current == "filled" || current == "partially_filled") return;
                    fields["status"] = mapped;
                    fields["broker_message"] = Truncate(msg, 300);
                }
                else
                {
                    if (current != "sent") return;
                    fields["broker_message"] = Truncate(msg, 300);
                }
                PatchOrder(id, null, fields);
            }
            catch (Exception ex)
            {
                Log.Write("Falha ao aplicar mensagem de roteamento: " + ex.Message);
            }
        }

        /// <summary>Converte o status do callback V2 (string numerica ou nome) para o status do app.</summary>
        public static string MapOrderStatus(string raw, out bool terminal)
        {
            terminal = false;
            string s = (raw ?? "").Trim().ToLowerInvariant();
            int n;
            if (int.TryParse(s, out n)) s = n.ToString(CultureInfo.InvariantCulture);
            switch (s)
            {
                case "0": case "new":
                case "10": case "pendingnew": case "pending_new":
                case "11": case "calculated":
                case "13": case "acceptedforbidding": case "accepted_for_bidding":
                case "16": case "received":
                case "201": case "hadescreated": case "hades_created":
                case "202": case "brokersent": case "broker_sent":
                case "203": case "clientcreated": case "client_created":
                case "206": case "delayfixgateway": case "delay_fix_gateway":
                case "207": case "scheduledorder": case "scheduled_order":
                    return "sent";
                case "1": case "partiallyfilled": case "partially_filled":
                    return "partially_filled";
                case "2": case "filled":
                    terminal = true;
                    return "filled";
                case "4": case "canceled":
                case "205": case "canceledbyadmin": case "canceled_by_admin":
                case "5": case "replaced":
                case "3": case "doneforday": case "done_for_day":
                case "12": case "expired":
                case "15": case "partiallyfilledcanceled": case "partially_filled_canceled":
                case "17": case "partiallyfilledexpired": case "partially_filled_expired":
                    terminal = true;
                    return "canceled";
                case "8": case "rejected":
                case "18": case "partiallyfilledrejected": case "partially_filled_rejected":
                case "204": case "ordernotcreated": case "order_not_created":
                    terminal = true;
                    return "rejected";
                default:
                    return null;
            }
        }

        static string Truncate(string text, int max)
        {
            if (text == null) return "";
            return text.Length <= max ? text : text.Substring(0, max);
        }

        public void Dispose()
        {
            try { UploadStatus(true); } catch { }
            client.Dispose();
        }

        // ---- Diagnostico local (--real-status / --check-real): nunca envia ordem ----
        public static int RunCheck(Dictionary<string, string> cfg, string mode)
        {
            string flag = Cfg.Get(cfg, "B3_REAL_TRADING", "").Trim();
            bool enabled = flag == "1" || flag.Equals("true", StringComparison.OrdinalIgnoreCase) || flag.Equals("yes", StringComparison.OrdinalIgnoreCase);
            bool key = Cfg.Get(cfg, "B3_PROFIT_DLL_KEY", "").Trim().Length > 0;
            bool user = Cfg.Get(cfg, "B3_PROFIT_USER", "").Trim().Length > 0;
            bool pass = Cfg.Get(cfg, "B3_PROFIT_PASSWORD", "").Length > 0;
            bool routing = Cfg.Get(cfg, "B3_PROFIT_ROUTING_PASSWORD", "").Length > 0;
            bool account = Cfg.Get(cfg, "B3_PROFIT_ACCOUNT", "").Trim().Length > 0;
            bool creds = key && user && pass && routing;
            Console.WriteLine("B3_REAL_TRADING: " + (enabled ? "ligado" : "desligado (padrao)"));
            Console.WriteLine("Credenciais ProfitDLL: chave=" + (key ? "presente" : "ausente") +
                              " usuario=" + (user ? "presente" : "ausente") +
                              " senha_login=" + (pass ? "presente" : "ausente") +
                              " senha_roteamento=" + (routing ? "presente" : "ausente") +
                              " conta=" + (account ? "presente" : "ausente"));
            Console.WriteLine("Nenhuma senha/chave e exibida. Nenhuma ordem e enviada por este comando.");

            string dllPath = Cfg.Get(cfg, "B3_PROFIT_DLL_PATH", "").Trim();
            var client = new ProfitDllClient();
            try
            {
                if (mode == "--real-status")
                {
                    string found = "";
                    if (dllPath.Length > 0 && File.Exists(dllPath)) found = dllPath;
                    else
                    {
                        foreach (string name in new string[] { "ProfitDLL64.dll", "ProfitDLL.dll" })
                        {
                            string local = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, name);
                            if (File.Exists(local)) { found = local; break; }
                        }
                    }
                    Console.WriteLine("ProfitDLL.dll: " + (found.Length > 0 ? "encontrada em " + found : "ausente (bin/ProfitDLL64.dll ou B3_PROFIT_DLL_PATH)"));
                    return 0;
                }

                string loadError;
                if (!client.LoadDll(dllPath, out loadError))
                {
                    Console.WriteLine("ProfitDLL.dll: " + loadError);
                    Console.WriteLine(client.ReadyToRoute ? "Estado: pronta" : "Estado: sem DLL (nenhuma ordem pode ser enviada; use o fluxo assistido manual).");
                    return enabled ? 3 : 0;
                }
                Console.WriteLine("ProfitDLL.dll: carregada de " + client.LoadedPath);
                if (!enabled)
                {
                    Console.WriteLine("Estado: desligada por B3_REAL_TRADING; login nao iniciado. Nada sera enviado.");
                    return 0;
                }
                if (!creds)
                {
                    Console.WriteLine("Estado: credenciais incompletas no bridge.env; login nao iniciado.");
                    return 2;
                }
                int code = client.Initialize();
                if (code != 0)
                {
                    Console.WriteLine("DLLInitializeLogin falhou: " + ProfitDllClient.ErrorText(code));
                    return 1;
                }
                DateTime deadline = DateTime.UtcNow.AddSeconds(10);
                bool printedAccounts = false;
                while (DateTime.UtcNow < deadline && !client.ReadyToRoute)
                {
                    client.DrainEvents(null, null, null);
                    if (!printedAccounts && client.LoginConnected && client.RoutingConnected)
                    {
                        printedAccounts = true;
                        RefreshAccountsDuringCheck(client);
                    }
                    Thread.Sleep(200);
                }
                client.DrainEvents(null, null, null);
                Console.WriteLine("Login: " + (client.LoginConnected ? "conectado" : "pendente"));
                Console.WriteLine("Roteamento: " + (client.RoutingConnected ? "conectado" : "pendente"));
                Console.WriteLine("Corretora: " + (client.BrokerConnected ? "conectada" : "pendente"));
                Console.WriteLine("Market data: " + (client.MarketConnected ? "conectado" : "pendente"));
                if (client.LastMessage.Length > 0) Console.WriteLine("Mensagem: " + client.LastMessage);
                Console.WriteLine("Estado: " + (client.ReadyToRoute ? "pronto para rotear ordens (teste nao envia ordens)" : "sem roteamento ativo; ordens reais nao serao enviadas"));
                return client.ReadyToRoute ? 0 : 4;
            }
            finally
            {
                client.Dispose();
            }
        }

        static void RefreshAccountsDuringCheck(ProfitDllClient client)
        {
            var list = client.GetAccounts();
            if (list.Count == 0) return;
            foreach (var acc in list)
            {
                Console.WriteLine("Conta: corretora=" + acc.BrokerID + " conta=" + acc.AccountID + (acc.SubAccountID.Length > 0 ? " sub=" + acc.SubAccountID : ""));
            }
        }
    }
}
