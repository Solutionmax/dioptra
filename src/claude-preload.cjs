const { contextBridge, ipcRenderer } = require('electron');
// Worker preloads have no location in their isolated world. Inspect the main
// world's origin before exposing anything; ordinary pages receive no bridge.
const origin = contextBridge.executeInMainWorld({ func: () => globalThis.location?.href?.split('/').slice(0,3).join('/') });
if (origin === 'chrome-extension://fcoeoabgfenejglbffodgkkbkcdhcgfn') {
  contextBridge.executeInMainWorld({
    func: (invoke, subscribe) => {
      const events = new Map();
      const event = name => {
        if (!events.has(name)) {
          const listeners = new Set();
          events.set(name, { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), hasListener: fn => listeners.has(fn), hasListeners: () => listeners.size > 0, dispatch: args => { for (const fn of [...listeners]) { try { fn(...args); } catch (e) { console.error(e); } } } });
        }
        return events.get(name);
      };
      const internalListeners = new Set();
      const internal = chrome.runtime.onMessage;
      const addInternal = internal.addListener.bind(internal), removeInternal = internal.removeListener.bind(internal);
      internal.addListener = fn => { internalListeners.add(fn); addInternal(fn); };
      internal.removeListener = fn => { internalListeners.delete(fn); removeInternal(fn); };
      const nativeMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
      const panelMessages = new Set(['CIC_IFRAME_BRIDGE_INIT','CIC_IFRAME_TOOL_CALL','CIC_IFRAME_AGENT_STATE']);
      if (typeof window !== 'undefined' && location.pathname === '/sidepanel.html') chrome.runtime.sendMessage = (...args) => {
        if (!panelMessages.has(args[0]?.type)) return nativeMessage(...args);
        const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
        // A native round trip wakes the worker and proves its vendor listeners are ready.
        const result = nativeMessage({type:'check_native_host_status'}).then(()=>invoke('panel.message',[args[0]])).then(r=>{if(r.error)throw new Error(r.error);return r.value;});
        if (!callback) return result;
        result.then(callback,error=>{const previous=Object.getOwnPropertyDescriptor(chrome.runtime,'lastError');Object.defineProperty(chrome.runtime,'lastError',{configurable:true,value:{message:error.message}});try{callback();}finally{if(previous)Object.defineProperty(chrome.runtime,'lastError',previous);else delete chrome.runtime.lastError;}});
      };
      const externalListeners = new Set();
      const external = chrome.runtime.onMessageExternal;
      const addExternal = external.addListener.bind(external), removeExternal = external.removeListener.bind(external);
      external.addListener = fn => { externalListeners.add(fn); addExternal(fn); };
      external.removeListener = fn => { externalListeners.delete(fn); removeExternal(fn); };
      subscribe((name, args) => {
        if (name === 'dioptra-internal') {
          const [id,message,sender] = args;
          for (const fn of internalListeners) {
            try { const result=fn(message,sender,response=>invoke('panel.reply',[id,response]));
              if (result && typeof result.then === 'function') result.then(response=>{if(response!==undefined)invoke('panel.reply',[id,response]);},()=>invoke('panel.reply',[id,{ok:false,error:'Claude worker could not process the panel request.'}]));
            } catch { invoke('panel.reply',[id,{ok:false,error:'Claude worker could not process the panel request.'}]); }
          }
        } else if (name === 'dioptra-external') {
          const [id,message,sender] = args;
          for (const fn of externalListeners) fn(message,sender,response=>invoke('external.reply',[id,response]));
        } else events.get(name)?.dispatch(args);
      });
      const call = name => (...args) => {
        const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
        const result = invoke(name, args).then(r => { if (r.error) throw new Error(r.error); return r.value; });
        if (!callback) return result;
        result.then(value => callback(value), error => {
          // Match Chrome's callback error lifetime; promise calls reject normally.
          const previous = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError');
          Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: error.message } });
          try { callback(); } finally { if (previous) Object.defineProperty(chrome.runtime,'lastError',previous); else delete chrome.runtime.lastError; }
        });
      };
      const api = (name, methods, listeners = []) => {
        const obj = chrome[name] || (chrome[name] = {});
        for (const method of methods) obj[method] = call(`${name}.${method}`);
        for (const listener of listeners) obj[listener] = event(`${name}.${listener}`);
        return obj;
      };
      if (typeof window !== 'undefined') window.addEventListener('message', event => {
        if (event.origin !== 'https://claude.ai' || !['cic_sidepanel_ready','cic_sidepanel_logged_out','cic_sidepanel_cowork_unavailable'].includes(event.data?.type)) return;
        invoke('diagnostics.signal', [event.data.type]).catch(() => {});
      });
      const nativeScript=chrome.scripting.executeScript.bind(chrome.scripting);
      chrome.scripting.executeScript=(details,callback)=>{
        const result=invoke('scripting.executeScript',[{...details,func:details.func?.toString()}]).then(r=>{
          if(r.error) throw new Error(r.error);
          return r.value.native ? nativeScript(details) : r.value.results;
        });
        if(!callback) return result;
        result.then(callback,error=>{
          const previous=Object.getOwnPropertyDescriptor(chrome.runtime,'lastError');
          Object.defineProperty(chrome.runtime,'lastError',{configurable:true,value:{message:error.message}});
          try{callback();}finally{if(previous)Object.defineProperty(chrome.runtime,'lastError',previous);else delete chrome.runtime.lastError;}
        });
      };
      api('debugger', ['attach', 'detach', 'sendCommand', 'getTargets'], ['onEvent', 'onDetach']);
      const groups = api('tabGroups', ['get', 'query', 'update']);
      groups.Color = Object.fromEntries(['GREY','BLUE','RED','YELLOW','GREEN','PINK','PURPLE','CYAN','ORANGE'].map(c => [c,c.toLowerCase()]));
      groups.TAB_GROUP_ID_NONE = -1;
      api('sidePanel', ['open', 'setOptions']);
      const identity = api('identity', ['launchWebAuthFlow']);
      identity.getRedirectURL = (path = '') => `https://${chrome.runtime.id}.chromiumapp.org/${path}`;
      api('tabs', ['query','get','getCurrent','create','update','remove','reload','goBack','goForward','group','ungroup','captureVisibleTab','discard'], ['onActivated','onRemoved','onUpdated']);
      chrome.tabs.TAB_ID_NONE = -1;
      api('windows', ['get','getCurrent','getLastFocused','create','update','remove','getAll'], ['onRemoved','onFocusChanged']);
      chrome.windows.WINDOW_ID_NONE = -1;
      chrome.windows.WINDOW_ID_CURRENT = -2;
      const dnr = api('declarativeNetRequest', ['updateSessionRules']);
      dnr.RuleActionType = { MODIFY_HEADERS: 'modifyHeaders' };
      dnr.HeaderOperation = { SET: 'set', REMOVE: 'remove', APPEND: 'append' };
      dnr.ResourceType = { XMLHTTPREQUEST: 'xmlhttprequest', OTHER: 'other', WEBSOCKET: 'websocket' };
      api('action', ['getUserSettings','setBadgeBackgroundColor','setBadgeText','setBadgeTextColor','setTitle'], ['onClicked']);
      // ponytail: onCreatedNavigationTarget exists but never fires (Claude tracked new tabs without it before 1.0.118);
      // dispatch it from bind() in claude.cjs when a page opens a tab, if Claude needs it.
      api('webNavigation', ['getAllFrames'], ['onBeforeNavigate','onCommitted','onCompleted','onErrorOccurred','onCreatedNavigationTarget','onHistoryStateUpdated','onReferenceFragmentUpdated']);
      const settle = (result, callback) => {
        if (!callback) return result;
        result.then(callback, error => {
          const previous = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError');
          Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: error.message } });
          try { callback(); } finally { if (previous) Object.defineProperty(chrome.runtime, 'lastError', previous); else delete chrome.runtime.lastError; }
        });
      };
      // A Live tab is answered by Dioptra. Other tabs belong to Chromium: one empty script run there names the
      // document, the same id Chromium's scripting accepts in target.documentIds.
      chrome.webNavigation.getFrame = (details, callback) => settle(invoke('webNavigation.getFrame', [details]).then(async r => {
        if (r.error) throw new Error(r.error);
        const { native, frame } = r.value;
        if (!native) return frame;
        const [hit] = await nativeScript({ target: { tabId: details.tabId, frameIds: [details.frameId] }, injectImmediately: true, func: () => location.href }).catch(() => []);
        return hit ? { ...frame, url: hit.result, documentId: hit.documentId } : details.frameId === 0 ? frame : null;
      }), callback);
      chrome.extension.isAllowedIncognitoAccess = callback => settle(Promise.resolve(false), callback); // Dioptra has no incognito windows
      // Dioptra has no menus for extensions: accept them and do nothing, so the worker starts as it does in Chrome.
      let nextMenu = 1;
      const later = args => { const callback = typeof args.at(-1) === 'function' ? args.pop() : null; if (callback) queueMicrotask(callback); };
      chrome.contextMenus = {
        onClicked: event('contextMenus.onClicked'),
        create: (props, ...rest) => { later(rest); return props?.id ?? nextMenu++; },
        update: (...args) => { later(args); return Promise.resolve(); },
        remove: (...args) => { later(args); return Promise.resolve(); },
        removeAll: (...args) => { later(args); return Promise.resolve(); }
      };
      api('notifications', ['create','clear'], ['onClicked']);
      api('downloads', ['download','search'], ['onChanged','onCreated']);
      api('permissions', ['contains','remove'], ['onAdded','onRemoved']);
      api('commands', ['getAll'], ['onCommand']);
      chrome.runtime.openOptionsPage = call('runtime.openOptionsPage');
      // Almost every Claude version listens to an event that was not there before, and one missing event stops its whole
      // worker (1.0.107, 1.0.118, 1.0.124). So an event Dioptra does not know exists and never fires, also in an API that
      // the manifest asks for and Electron lacks. A missing method stays undefined: silence there would hide a real fault.
      const { permissions = [], optional_permissions: optional = [] } = chrome.runtime.getManifest();
      for (const name of [...permissions, ...optional]) if (/^[a-z]\w*$/i.test(name) && !chrome[name]) chrome[name] = {};
      for (const name of Object.keys(chrome)) {
        const target = chrome[name];
        if (!target || typeof target !== 'object') continue;
        Object.setPrototypeOf(target, new Proxy(Object.getPrototypeOf(target) || {}, {
          get: (proto, key, self) => typeof key === 'string' && /^on[A-Z]/.test(key) && !(key in proto) ? event(`${name}.${key}`) : Reflect.get(proto, key, self)
        }));
      }
    },
    args: [
      (method, args) => ipcRenderer.invoke('claude-api', method, args),
      callback => ipcRenderer.on('claude-event', (_event, name, args) => callback(name, args))
    ]
  });
}
