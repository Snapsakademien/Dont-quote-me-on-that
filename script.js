var db = firebase.firestore();
// Offline cache. Firestore has no expiry of its own, so the cache is cleared when
// CACHE_VERSION changes (bump it to force every browser to start fresh, for example after
// editing or deleting old quotes) or when it is older than CACHE_MAX_AGE_DAYS.
var CACHE_VERSION = 1;
var CACHE_MAX_AGE_DAYS = 365;
var CACHE_KEY = "quoteCacheStamp";

// Resolves once the cache is ready. Nothing may read from Firestore before that.
var cacheReady = (function(){
    var stamp = null;
    try { stamp = JSON.parse(localStorage.getItem(CACHE_KEY)); } catch (e) {}
    var maxAgeMs = CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    var stale = !stamp || stamp.version !== CACHE_VERSION || Date.now() - stamp.since > maxAgeMs;
    var cleared = Promise.resolve(true);
    if (stale) {
        // Fails if the site is open in another tab; the old cache is then kept until the next visit
        cleared = db.clearPersistence().then(function(){ return true; }, function(error){
            console.warn("Could not clear the offline cache: ", error.code);
            return false;
        });
    }
    return cleared.then(function(ok){
        if (stale && ok) {
            localStorage.setItem(CACHE_KEY, JSON.stringify({version: CACHE_VERSION, since: Date.now()}));
        }
        return db.enablePersistence({synchronizeTabs: true});
    }).catch(function(error){
        // failed-precondition: browser lacks multi-tab support. unimplemented: no IndexedDB. The page works without the cache.
        console.warn("Offline cache unavailable: ", error.code);
    });
})();
var form = document.querySelector("#form");
var loginEl = document.querySelector("#login");
var citatFormBtn = document.querySelector(".btn-addQuote");
citatFormBtn.addEventListener('click', function(){toggleElement(form)});
form.addEventListener('submit', onSubmit);
loginEl.addEventListener('submit', login);

citatFormBtn.style.display = "none";
loginEl.style.display = "none";
form.style.display = "none";


firebase.auth().onAuthStateChanged(function(user) {
    if (user) {
        console.log("User logged in");
        loginEl.style.display = "none";
        citatFormBtn.style.display = "block";
        
        updateQuotes();
    } else {
        citatFormBtn.style.display = "none";
        loginEl.style.display = "block";
        console.log("User logged out");

    }
  });

  var PAGE_SIZE = 20;
  var quotesEl = document.querySelector("#quotes");
  var sentinel = document.querySelector("#quotes-sentinel");
  var nextHigh = null; // highest quote number of the next page to load; null before the first page
  var loading = false;
  var allLoaded = false;
  var generation = 0;
  var useCache = true;
  var observer = new IntersectionObserver(function(entries){
      if (entries[0].isIntersecting) {
          loadMoreQuotes();
      }
  }, {rootMargin: "200px"});

  function quoteData(querySnapshot){
      return querySnapshot.docs.map(function(doc){
          return doc.data();
      });
  }

  // First page: the newest quotes. Remembers where the next page starts.
  function applyFirstPage(querySnapshot){
      var lowest = querySnapshot.size ? querySnapshot.docs[querySnapshot.size-1].data().number : 0;
      nextHigh = (lowest || 0) - 1;
      allLoaded = querySnapshot.size < PAGE_SIZE || nextHigh < 1;
  }

  function docIds(querySnapshot){
      return querySnapshot.docs.map(function(doc){ return doc.id; }).join(",");
  }

  // Builds one quote box. Everything from the database goes in through textContent,
  // so a quote can never inject HTML or script into the page.
  function createQuoteBox(quote){
    var box = document.createElement("div");
    box.className = "citat-box";

    var text = document.createElement("div");
    text.className = "citat";
    var number = Number(quote.number);
    if (Number.isInteger(number) && number > 0) {
        box.id = String(number);
        var link = document.createElement("a");
        link.className = "link";
        link.href = "#" + number;
        link.textContent = "#" + number;
        text.appendChild(link);
    }
    text.appendChild(document.createTextNode(quote.quote));

    var person = document.createElement("div");
    person.className = "person";
    var who = document.createElement("i");
    who.textContent = "-" + quote.who + ", " + new Intl.DateTimeFormat("sv-SE").format(quote.datetime.toDate());
    person.appendChild(who);

    box.appendChild(text);
    box.appendChild(person);
    return box;
  }

  function renderQuotes(quotes){
    var fragment = document.createDocumentFragment();
    quotes.forEach(function(quote){
        fragment.appendChild(createQuoteBox(quote));
    });
    quotesEl.appendChild(fragment);
  }

  // Loads the next page. The first page (the newest quotes) is shown from the cache at once
  // and then checked against the server, since that is where new quotes appear.
  // Older pages are a range of quote numbers. The cache is used when it holds every quote in
  // the range, which it can tell because the numbers are consecutive. Otherwise the server is asked.
  function loadMoreQuotes(){
    if (loading || allLoaded) {
        return;
    }
    loading = true;
    var thisGeneration = generation;

    function finish(){
        loading = false;
        // Re-observe so a page that doesn't fill the screen triggers the next load
        observer.unobserve(sentinel);
        if (!allLoaded) {
            observer.observe(sentinel);
        }
    }

    function fail(error){
        loading = false;
        console.error("Error loading quotes: ", error);
    }

    var quotes = db.collection("quotes");

    if (nextHigh !== null) {
        var high = nextHigh;
        var low = Math.max(1, high - PAGE_SIZE + 1);
        var range = quotes.where("number", "<=", high).where("number", ">=", low).orderBy("number", "desc");
        range.get({source: "cache"}).catch(function(){ return null; }).then(function(cached){
            if (thisGeneration !== generation) {
                return;
            }
            if (cached && cached.size === high - low + 1) {
                return cached;
            }
            return range.get();
        }).then(function(snapshot){
            if (thisGeneration !== generation) {
                return;
            }
            renderQuotes(quoteData(snapshot));
            nextHigh = low - 1;
            allLoaded = low <= 1;
            finish();
        }).catch(fail);
        return;
    }

    var query = quotes.orderBy("number", "desc").limit(PAGE_SIZE);
    var cachePromise = useCache ? query.get({source: "cache"}).catch(function(){ return null; }) : Promise.resolve(null);
    cachePromise.then(function(cached){
        if (thisGeneration !== generation) {
            return;
        }
        var cachedIds = cached && !cached.empty ? docIds(cached) : null;
        if (cachedIds) {
            renderQuotes(quoteData(cached));
        }
        return query.get({source: "server"}).then(function(server){
            if (thisGeneration !== generation) {
                return;
            }
            if (docIds(server) !== cachedIds) {
                quotesEl.innerHTML = "";
                renderQuotes(quoteData(server));
            }
            applyFirstPage(server);
            finish();
        }, function(error){
            if (thisGeneration !== generation) {
                return;
            }
            if (!cachedIds) {
                throw error;
            }
            // Offline: keep what the cache showed
            applyFirstPage(cached);
            finish();
        });
    }).catch(fail);
  }

  // skipCache: after a submit, so the list doesn't flash the old first page before the new quote
  function updateQuotes(skipCache){
    generation++;
    var thisGeneration = generation;
    useCache = !skipCache;
    nextHigh = null;
    loading = false;
    allLoaded = false;
    quotesEl.innerHTML = "";
    observer.unobserve(sentinel);
    cacheReady.then(function(){
        if (thisGeneration === generation) {
            observer.observe(sentinel);
        }
    });
  }


//Form submissions

function onSubmit(e){
    e.preventDefault();

    console.log("Submitting form...");
    var quote = e.target[0].value;
    var who = e.target[1].value;
    // Client transactions can't run queries, so read the highest number and add one.
    // Two submits at the same moment could get the same number.
    db.collection("quotes").orderBy("number", "desc").limit(1).get().then(function(snapshot){
        var last = snapshot.empty ? 0 : snapshot.docs[0].data().number || 0;
        return db.collection("quotes").add({
            quote: quote,
            who: who,
            number: last + 1,
            datetime: firebase.firestore.Timestamp.fromDate(new Date())
        });
    }).then(function(docref){
        console.log(docref + " successfully added.");
        updateQuotes(true);
    }).catch(function(error){
        alert('Could not submit. Are you logged in?');
        console.error("Error adding doc: ", error);
    });
    
    e.target[0].value = "";
    e.target[1].value = "";
}

function login(event){
    event.preventDefault();
    console.log(event);
    var email = event.target[0].value;
    var password = event.target[1].value;
    firebase.auth().signInWithEmailAndPassword(email, password).catch(function(error) {
        var errorCode = error.code;
        var errorMsg = error.message;
        alert("Login failed. Try again. Bitch. I've got all day.");
    });
}

function toggleElement(el){
    el.style.display = el.style.display === "none" ? "block": "none";
}

// Install Service Workers because PWAs are cool
if ('serviceWorker' in navigator) {
    window.addEventListener('load', function() {
      navigator.serviceWorker.register('/sw.js').then(function(registration) {
        // Registration was successful
        console.log('ServiceWorker registration successful with scope: ', registration.scope);
      }, function(err) {
        // registration failed :(
        console.log('ServiceWorker registration failed: ', err);
      });
    });
  }
