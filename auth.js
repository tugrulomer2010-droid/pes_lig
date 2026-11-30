/* PES Lig frontend connection. The browser only uses the publishable key. */
(() => {
  const cfg = window.PES_LIG_CONFIG || {};
  const hasKey = cfg.publishableKey && !cfg.publishableKey.includes('PASTE_');
  const db = window.supabase && hasKey
    ? window.supabase.createClient(cfg.supabaseUrl, cfg.publishableKey)
    : null;
  let authMode = 'login';
  let currentUser = null;
  let currentProfile = null;
  let activeLeague = null;
  let activeTab = 'standings';
  let activeMatchId = null;

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const teamMark = (profile) => profile?.team_logo_url ? `<img src="${esc(profile.team_logo_url)}" alt="">` : esc((profile?.team_name || profile?.username || 'T')[0].toUpperCase());
  const setStatus = (id, text, error = false) => { const el = $(id); if (el) { el.textContent = text; el.style.color = error ? '#ff9999' : ''; } };
  const usernameEmail = (username) => `${username.toLowerCase()}@auth.peslig.invalid`;
  const setScreen = (screen) => {
    ['authScreen','profileSetup','profileEdit','home','league','adminView'].forEach(id => $(id)?.classList.toggle('hidden', id !== screen));
  };

  function setAuthMode(mode) {
    authMode = mode;
    $('authTitle').textContent = mode === 'signup' ? 'Hesap oluştur' : 'Giriş yap';
    $('authIntro').textContent = mode === 'signup'
      ? 'Bir kullanıcı adı ve şifre seç. E-posta adresi istemiyoruz.'
      : 'Liglerini, maçlarını ve puan durumunu takip etmek için hesabına giriş yap.';
    $('authSubmit').textContent = mode === 'signup' ? 'Hesap oluştur' : 'Giriş yap';
    $('authSwitch').textContent = mode === 'signup' ? 'Hesabın var mı? Giriş yap' : 'Hesabın yok mu? Kayıt ol';
    $('authPassword').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    setStatus('authStatus', '');
  }

  async function readProfile(user) {
    const { data, error } = await db.from('profiles')
      .select('user_id,username,team_name,team_logo_url')
      .eq('user_id', user.id).single();
    if (error) throw error;
    return data;
  }

  async function enterApp(user) {
    currentUser = user;
    try {
      currentProfile = await readProfile(user);
    } catch (error) {
      setScreen('authScreen');
      setStatus('authStatus', `Profil açılamadı: ${error.message}`, true);
      return;
    }
    $('profileChip').textContent = currentProfile.username;
    $('profileChip').classList.remove('hidden');
    $('profileEditEntry').classList.remove('hidden');
    const admin = await db.rpc('is_admin');
    $('adminEntry').classList.toggle('hidden', !admin.data);
    $('signOut').classList.remove('hidden');
    if (!currentProfile.team_name) {
      setScreen('profileSetup');
      return;
    }
    setScreen('home');
    await loadHomeLeagues();
  }

  async function submitAuth(event) {
    event.preventDefault();
    if (!db) {
      setStatus('authStatus', 'Supabase bağlantısı hazır değil. config.js içine Publishable key ekle.', true);
      return;
    }
    const username = $('authUsername').value.trim().toLowerCase();
    const password = $('authPassword').value;
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      setStatus('authStatus', 'Kullanıcı adı 3–20 karakter olmalı; harf, rakam ve _ kullanabilirsin.', true);
      return;
    }
    $('authSubmit').disabled = true;
    setStatus('authStatus', authMode === 'signup' ? 'Hesap oluşturuluyor…' : 'Giriş yapılıyor…');
    try {
      let result;
      if (authMode === 'signup') {
        if (password.length < 8) throw new Error('Şifre en az 8 karakter olmalı.');
        result = await db.auth.signUp({
          email: usernameEmail(username),
          password,
          options: { data: { username } }
        });
        if (result.error) throw result.error;
        if (!result.data.session) {
          setStatus('authStatus', 'Kayıt oluşturuldu ama oturum açılmadı. Confirm email ayarının kapalı olduğunu kontrol et.', true);
          return;
        }
        await enterApp(result.data.user);
      } else {
        result = await db.auth.signInWithPassword({ email: usernameEmail(username), password });
        if (result.error) throw result.error;
        await enterApp(result.data.user);
      }
    } catch (error) {
      setStatus('authStatus', error.message || 'Giriş yapılamadı. Bilgileri kontrol edip tekrar dene.', true);
    } finally {
      $('authSubmit').disabled = false;
    }
  }

  async function submitProfile(event) {
    event.preventDefault();
    const teamName = $('teamNameInput').value.trim();
    if (!teamName) return;
    const button = $('profileForm').querySelector('button');
    button.disabled = true;
    setStatus('profileStatus', 'Profil kaydediliyor…');
    let teamLogo;
    try { teamLogo = await readLogoFile('teamLogoInput'); }
    catch (error) { button.disabled = false; setStatus('profileStatus', error.message, true); return; }
    const changes = { team_name: teamName };
    if (teamLogo) changes.team_logo_url = teamLogo;
    const { error } = await db.from('profiles').update(changes).eq('user_id', currentUser.id);
    button.disabled = false;
    if (error) { setStatus('profileStatus', `Kaydedilemedi: ${error.message}`, true); return; }
    currentProfile.team_name = teamName;
    if (teamLogo) currentProfile.team_logo_url = teamLogo;
    $('profileChip').textContent = currentProfile.username;
    setScreen('home');
    await loadHomeLeagues();
  }

  function openProfileEdit() {
    $('editTeamName').value = currentProfile?.team_name || '';
    $('editTeamLogo').value = '';
    setStatus('profileEditStatus', '');
    setScreen('profileEdit');
  }

  function readLogoFile(inputId) {
    const file = $(inputId).files?.[0];
    if (!file) return Promise.resolve(null);
    if (!file.type.startsWith('image/')) return Promise.reject(new Error('Logo için bir görsel dosyası seç.'));
    if (file.size > 5 * 1024 * 1024) return Promise.reject(new Error('Görsel 5 MB veya daha küçük olmalı.'));
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Logo dosyası okunamadı.'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('Bu görsel açılamadı.'));
        image.onload = () => {
          const scale = Math.min(1, 256 / Math.max(image.width, image.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/png'));
        };
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function submitProfileEdit(event) {
    event.preventDefault();
    const button = $('profileEditForm').querySelector('button');
    button.disabled = true;
    try {
      const changes = { team_name: $('editTeamName').value.trim() };
      const teamLogo = await readLogoFile('editTeamLogo');
      if (teamLogo) changes.team_logo_url = teamLogo;
      const { error } = await db.from('profiles').update(changes).eq('user_id', currentUser.id);
      if (error) throw error;
      currentProfile = { ...currentProfile, ...changes };
      setScreen('home');
      await loadHomeLeagues();
    } catch (error) {
      setStatus('profileEditStatus', error.message || 'Profil güncellenemedi.', true);
    } finally { button.disabled = false; }
  }

  async function loadHomeLeagues() {
    const list = $('leagueList');
    if (!list) return;
    list.innerHTML = '<div class="message">Liglerin yükleniyor…</div>';
    const { data: memberships, error: memberError } = await db.from('league_members')
      .select('league_id,role').eq('user_id', currentUser.id).eq('status', 'approved');
    if (memberError) { list.innerHTML = `<div class="message">Ligler yüklenemedi: ${esc(memberError.message)}</div>`; return; }
    if (!memberships?.length) { list.innerHTML = '<div class="empty-state"><h3>Henüz bir ligin yok</h3><p>Yeni lig oluşturabilir veya arkadaşının koduyla katılma isteği gönderebilirsin.</p></div>'; return; }
    const ids = memberships.map(item => item.league_id);
    const { data: leagues, error } = await db.from('leagues')
      .select('id,name,description,code,owner_id,fixtures_generated').in('id', ids).order('created_at', { ascending: false });
    if (error) { list.innerHTML = `<div class="message">Ligler yüklenemedi: ${esc(error.message)}</div>`; return; }
    const roleById = new Map(memberships.map(item => [item.league_id, item.role]));
    list.innerHTML = (leagues || []).map(league => `<button class="league-row clickable" data-league-id="${esc(league.id)}" style="width:100%;text-align:left;color:inherit"><span class="crest">${esc(league.name[0]?.toUpperCase() || 'L')}</span><span class="league-info"><strong>${esc(league.name)}</strong><small>${league.fixtures_generated ? 'Fikstür oluşturuldu' : 'Fikstür bekliyor'} · ${roleById.get(league.id) === 'owner' ? 'Sen kurdun' : 'Katıldın'}</small></span><span class="status">${roleById.get(league.id) === 'owner' ? 'Kurucu sensin' : 'Üyesisin'}</span></button>`).join('');
    list.querySelectorAll('[data-league-id]').forEach(card => card.addEventListener('click', () => openLeague(card.dataset.leagueId)));
  }

  function openModal(action) {
    $('modal').classList.add('show');
    $('authFields').classList.toggle('hidden', action === 'create' || action === 'join');
    $('createFields').classList.toggle('hidden', action !== 'create');
    $('codeField').classList.toggle('hidden', action !== 'join');
    $('joinMessage').classList.add('hidden');
    $('switch').classList.add('hidden');
    $('modalTitle').textContent = action === 'create' ? 'Lig Oluştur' : 'Lige Katıl';
    $('modalDesc').textContent = action === 'create' ? 'Lig adını ve açıklamasını belirle.' : 'Arkadaşından aldığın lig kodunu gir.';
    $('modalSubmit').textContent = action === 'create' ? 'Ligi Oluştur' : 'İstek Gönder';
    $('modal').dataset.action = action;
  }

  async function submitLeagueModal(event) {
    if ($('modal').dataset.action === 'create') {
      event.preventDefault();
      const name = $('newLeagueName').value.trim();
      const description = $('newLeagueDescription').value.trim();
      const { data, error } = await db.rpc('create_league', {
        p_name: name,
        p_description: description
      });
      if (error) { setStatus('joinMessage', error.message, true); $('joinMessage').classList.remove('hidden'); return; }
      closeModal();
      await loadHomeLeagues();
      await openLeague(data);
    } else if ($('modal').dataset.action === 'join') {
      event.preventDefault();
      const code = $('joinCode').value.trim();
      const { data, error } = await db.rpc('request_to_join', { p_code: code });
      const message = $('joinMessage');
      message.classList.remove('hidden');
      message.textContent = error ? error.message : 'Katılma isteğin kurucuya gönderildi. Onaylanınca Liglerim listende görünür.';
      if (error) message.style.color = '#ff9999';
      else message.style.color = '';
    }
  }

  async function openLeague(id) {
    const { data: league, error } = await db.from('leagues').select('*').eq('id', id).single();
    if (error) { alert('Lig açılamadı: ' + error.message); return; }
    activeLeague = league;
    const adminCheck = await db.rpc('is_admin');
    activeLeague.role = league.owner_id === currentUser.id || adminCheck.data ? 'owner' : 'member';
    $('leagueName').textContent = league.name;
    $('leagueCode').textContent = league.code;
    $('leagueDescription').textContent = league.description || '';
    document.querySelectorAll('.owner-only').forEach(tab => tab.classList.toggle('hidden', league.owner_id !== currentUser.id && !adminCheck.data));
    await refreshPendingCount();
    activeTab = 'standings';
    showLeague();
  }

  function showLeague() {
    setScreen('league');
    $('leagueName').textContent = activeLeague.name;
    $('leagueCode').textContent = activeLeague.code;
    $('leagueDescription').textContent = activeLeague.description || '';
    renderTab(activeTab);
    window.scrollTo(0, 0);
  }

  function renderTab(tab, button) {
    if (activeLeague.owner_id !== currentUser.id && ['requests','settings'].includes(tab)) tab = 'standings';
    activeTab = tab;
    document.querySelectorAll('.tabs .tab').forEach(el => el.classList.remove('active'));
    if (button) button.classList.add('active');
    else {
      const index = ['standings','fixtures','teams','requests','settings'].indexOf(tab);
      if (index >= 0) document.querySelectorAll('.tabs .tab')[index].classList.add('active');
    }
    const names = {standings:['Puan Durumu','Onaylanan maç sonuçlarına göre güncellenir.'],fixtures:['Fikstür','Maçlar haftalara ayrılmış olarak görünür.'],teams:['Takımlar','Ligde onaylanan takımlar.'],requests:['Davetler','Katılmak isteyen arkadaşlarını yönet.'],settings:['Lig Ayarları','Ligini ve maç kurallarını düzenle.']};
    $('leagueHeading').textContent = names[tab][0];
    $('leagueSub').textContent = names[tab][1];
    if (tab === 'standings') renderStandings();
    if (tab === 'fixtures') renderFixtures();
    if (tab === 'teams') renderTeams();
    if (tab === 'requests') renderRequests();
    if (tab === 'settings') renderSettings();
  }

  async function getLeagueProfiles() {
    const { data: members, error } = await db.from('league_members').select('user_id,role,status,points_penalty').eq('league_id', activeLeague.id).eq('status','approved');
    if (error) throw error;
    const ids = members.map(item => item.user_id);
    const { data: profiles, error: profileError } = await db.from('profiles').select('user_id,username,team_name,team_logo_url').in('user_id', ids);
    if (profileError) throw profileError;
    return { members, profiles };
  }

  async function renderStandings() {
    const target = $('leagueContent'); target.innerHTML = '<div class="message">Puan durumu yükleniyor…</div>';
    try {
      const { members, profiles } = await getLeagueProfiles();
      const { data: matches, error } = await db.from('matches').select('*').eq('league_id', activeLeague.id);
      if (error) throw error;
      const stats = new Map(profiles.map(p => [p.user_id,{played:0,w:0,d:0,l:0,gf:0,ga:0,points:0,profile:p}]));
      (matches || []).forEach(m => { const h=stats.get(m.home_user_id),a=stats.get(m.away_user_id); if(!h||!a)return;if(m.status==='cancelled'){h.points-=Number(m.cancelled_penalty_points||0);a.points-=Number(m.cancelled_penalty_points||0);return;}if(m.status!=='confirmed')return;h.played++;a.played++;h.gf+=m.home_score;h.ga+=m.away_score;a.gf+=m.away_score;a.ga+=m.home_score;if(m.home_score>m.away_score){h.w++;a.l++;h.points+=3}else if(m.home_score<m.away_score){a.w++;h.l++;a.points+=3}else{h.d++;a.d++;h.points++;a.points++} });
      const memberPenalties = new Map(members.map(member => [member.user_id, Number(member.points_penalty || 0)]));
      stats.forEach((row,userId)=>{row.points-=memberPenalties.get(userId)||0;});
      const rows = [...stats.values()].sort((a,b)=>b.points-a.points||(b.gf-b.ga)-(a.gf-a.ga)||b.gf-a.gf);
        target.innerHTML = `<div class="table-card"><div class="table-title"><h2>Lig sıralaması</h2><small>3 puan galibiyet · 1 puan beraberlik</small></div><div class="team header"><span>#</span><span>TAKIM</span><span class="num" title="Oynanan">O</span><span class="num" title="Averaj">AV</span><span class="num" title="Attığı gol">AG</span><span class="num" title="Yediği gol">YG</span><span class="pts">P</span></div>${rows.map((s,i)=>`<div class="team"><span class="num">${i+1}</span><span class="teamname"><i class="mini-crest">${teamMark(s.profile)}</i>${esc(s.profile.team_name||s.profile.username)}</span><span class="num">${s.played}</span><span class="num">${s.gf-s.ga>0?'+':''}${s.gf-s.ga}</span><span class="num">${s.gf}</span><span class="num">${s.ga}</span><span class="pts">${s.points}</span></div>`).join('')}</div>`;
    } catch(error) { target.innerHTML = `<div class="message">Puan durumu yüklenemedi: ${esc(error.message)}</div>`; }
  }

  async function renderTeams() {
    const target=$('leagueContent'); target.innerHTML='<div class="message">Takımlar yükleniyor…</div>';
    try { const {profiles}=await getLeagueProfiles(); target.innerHTML=`<div class="table-card">${profiles.map((p,i)=>`<div class="team" style="grid-template-columns:40px 1fr auto"><span class="num">${i+1}</span><span class="teamname"><i class="mini-crest">${teamMark(p)}</i>${esc(p.team_name||p.username)}</span><span class="status">Onaylandı</span></div>`).join('')}</div>`; }
    catch(error){target.innerHTML=`<div class="message">Takımlar yüklenemedi: ${esc(error.message)}</div>`;}
  }

  async function renderFixtures() {
    const target=$('leagueContent'); target.innerHTML='<div class="message">Fikstür yükleniyor…</div>';
    if(!activeLeague.fixtures_generated){target.innerHTML=`<div class="fixture-tools"><p>Fikstür henüz oluşturulmadı.${activeLeague.owner_id===currentUser.id?' Lig Ayarları bölümünden oluşturabilirsin.':' Lig kurucusu oluşturunca burada görünür.'}</p>${activeLeague.owner_id===currentUser.id?'<button class="primary-btn" onclick="renderTab(\'settings\')">Lig Ayarlarına Git</button>':''}</div><div class="empty-state"><div class="empty-icon">▦</div><h3>Henüz fikstür yok</h3><p>Kurucu maç sayısını seçip fikstürü oluşturduğunda her tur burada listelenecek.</p></div>`;return;}
    const {data:matches,error}=await db.from('matches').select('*').eq('league_id',activeLeague.id).order('round_number').order('created_at');
    if(error){target.innerHTML=`<div class="message">Fikstür yüklenemedi: ${esc(error.message)}</div>`;return;}
    try {
      const {profiles}=await getLeagueProfiles(), names=new Map(profiles.map(p=>[p.user_id,p.team_name||p.username]));
      const rounds=new Map();(matches||[]).forEach(m=>{if(!rounds.has(m.round_number))rounds.set(m.round_number,[]);rounds.get(m.round_number).push(m)});
      target.innerHTML=[...rounds.entries()].map(([round,items])=>`<section class="round"><div class="round-title"><strong>${round}. Hafta</strong><span>${items.length} maç</span></div>${items.map(m=>{
        const score=m.status==='cancelled'?'— : —':m.home_score===null?'— : —':`${m.home_score} : ${m.away_score}`;
        let action='';
        if(m.status==='scheduled')action=`<button class="match-action" onclick="openScoreEntry('${m.id}')">Skor Gir</button>`;
        else if(m.status==='pending_opponent'&&m.submitted_by!==currentUser.id)action=`<button class="primary-btn" onclick="confirmScore('${m.id}')">Sonucu Onayla</button>`;
        else if(m.status==='pending_creator'&&activeLeague.role==='owner')action=`<button class="primary-btn" onclick="confirmScore('${m.id}')">Onayla</button>`;
        if(activeLeague.role==='owner'&&activeLeague.allow_match_cancellation!==false&&['scheduled','pending_opponent','pending_creator','disputed'].includes(m.status))action+=`<button class="match-action" onclick="cancelLeagueMatch('${m.id}')">Maçı İptal Et</button>`;
        const state=m.status==='pending_opponent'?'Rakip onayı bekliyor':m.status==='pending_creator'?'Kurucu onayı bekliyor':m.status==='confirmed'?'Onaylandı':m.status==='cancelled'?`İptal edildi · takım başına ${m.cancelled_penalty_points||0} puan ceza`:'';
        return `<div class="match"><span class="match-team">${esc(names.get(m.home_user_id)||'Takım')}</span><span class="score">${score}</span><span class="match-team away">${esc(names.get(m.away_user_id)||'Takım')}</span>${action}${state?`<span class="status" style="grid-column:1/-1;justify-self:start">${state}</span>`:''}</div>`
      }).join('')}</section>`).join('')||'<div class="empty-state"><h3>Henüz maç yok</h3></div>';
    } catch(e){target.innerHTML=`<div class="message">Takım adları yüklenemedi: ${esc(e.message)}</div>`;}
  }

  async function renderRequests() {
    const target=$('leagueContent'); target.innerHTML='<div class="message">İstekler yükleniyor…</div>';
    const {data:requests,error}=await db.from('league_members').select('user_id,created_at').eq('league_id',activeLeague.id).eq('status','pending').order('created_at');
    if(error){target.innerHTML=`<div class="message">İstekler yüklenemedi: ${esc(error.message)}</div>`;return;}
    const badge = $('pendingRequestCount'); if (badge) badge.textContent = String(requests?.length || 0);
    if(!requests?.length){target.innerHTML='<div class="empty-state"><h3>Bekleyen istek yok</h3><p>Yeni katılma istekleri burada görünür.</p></div>';return;}
    const {data:profiles}=await db.from('profiles').select('user_id,username,team_name').in('user_id',requests.map(r=>r.user_id));const names=new Map((profiles||[]).map(p=>[p.user_id,p.team_name||p.username]));
    target.innerHTML=`<div class="settings-card"><h3>Katılma istekleri <span style="color:var(--green)">${requests.length}</span></h3><p>Onayladıkların takım listesine ve fikstür katılımcılarına eklenir.</p>${requests.map(r=>`<div class="match" style="grid-template-columns:1fr auto auto"><span class="match-team">${esc(names.get(r.user_id)||'Oyuncu')}</span><button class="primary-btn" onclick="resolveRequest('${r.user_id}',true)">Onayla</button><button class="match-action" onclick="resolveRequest('${r.user_id}',false)">Reddet</button></div>`).join('')}</div>`;
  }

  async function refreshPendingCount() {
    const badge = $('pendingRequestCount');
    if (!badge || !activeLeague) return;
    const { count, error } = await db.from('league_members').select('user_id', { count: 'exact', head: true }).eq('league_id', activeLeague.id).eq('status', 'pending');
    badge.textContent = error ? '0' : String(count || 0);
  }

  function settingsHTML() {
    return `<div class="settings-card"><h3>Lig bilgileri</h3><div class="settings-form" style="align-items:stretch;flex-direction:column"><div class="field"><label>Lig adı</label><input id="editLeagueName" maxlength="40" value="${esc(activeLeague.name)}"></div><div class="field"><label>Açıklama</label><textarea id="editLeagueDescription" maxlength="180">${esc(activeLeague.description||'')}</textarea></div><button class="primary-btn" onclick="saveLeagueInfo()">Bilgileri Kaydet</button></div></div><div class="settings-card"><h3>Fikstür ayarları</h3><p>Her takım diğer takımlarla kaç kez karşılaşsın?</p><div class="settings-form"><div class="field"><label>Her rakiple maç sayısı</label><select id="legs" ${activeLeague.fixtures_generated?'disabled':''}><option value="1">1 maç</option><option value="2">2 maç (ev/deplasman)</option><option value="3">3 maç</option><option value="4">4 maç</option></select></div><button class="primary-btn" onclick="generateSchedule()" ${activeLeague.fixtures_generated?'disabled':''}>${activeLeague.fixtures_generated?'Fikstür oluşturuldu':'Fikstürü Oluştur'}</button></div></div><div class="settings-card"><h3>Maç iptali ve ceza ayarları</h3><p>Kurucu, onaylanmış maçlar dışındaki maçları iptal edebilir. İptalde seçtiğin ceza iki takımdan da düşülür.</p><label class="field" style="display:flex;align-items:center;gap:10px"><input id="allowMatchCancellation" type="checkbox" ${activeLeague.allow_match_cancellation!==false?'checked':''}> Kurucu maç iptal edebilsin</label><div class="field"><label for="cancelPenaltyPoints">İptal başına, takım başına puan cezası (0–10)</label><input id="cancelPenaltyPoints" type="number" min="0" max="10" value="${Number(activeLeague.cancel_penalty_points||0)}"></div><button class="primary-btn" onclick="saveMatchRules()">İptal ayarlarını kaydet</button></div><div class="settings-card"><h3>Maç sonucu onayı</h3><div class="field"><label>Onay yöntemi</label><select id="resultMode"><option value="opponent" ${activeLeague.result_mode==='opponent'?'selected':''}>Oyuncu skor girer, rakibi onaylar</option><option value="creator" ${activeLeague.result_mode==='creator'?'selected':''}>Kurucu kontrol eder veya skoru kendisi girer</option></select></div><button class="match-action" onclick="saveResultMode()">Onay yöntemini kaydet</button></div>`;
  }

  async function renderSettings() {
    const target=$('leagueContent'); target.innerHTML='<div class="message">Lig ayarları yükleniyor…</div>';
    try {
      const {members,profiles}=await getLeagueProfiles();
      const names=new Map(profiles.map(profile=>[profile.user_id,profile.team_name||profile.username]));
      target.innerHTML=settingsHTML()+`<div class="settings-card"><h3>Takımlardan puan düşür</h3><p>Ceza puanını seçip kaydet. 0 girerek cezayı kaldırabilirsin.</p>${members.map(member=>`<div class="league-row" style="margin:9px 0"><span class="league-info"><strong>${esc(names.get(member.user_id)||'Takım')}</strong><small>Şu anki ceza: ${Number(member.points_penalty||0)} puan</small></span><input id="penalty_${member.user_id}" type="number" min="0" max="1000" value="${Number(member.points_penalty||0)}" aria-label="Puan cezası"><button class="match-action" onclick="saveMemberPenalty('${member.user_id}')">Kaydet</button></div>`).join('')||'<p>Onaylı takım yok.</p>'}</div>`;
      const legs=$('legs');if(legs)legs.value=String(activeLeague.games_per_pair||1);
    } catch(error) { target.innerHTML=`<div class="message">Ayarlar yüklenemedi: ${esc(error.message)}</div>`; }
  }

  async function saveMatchRules() {
    const penalty=Number($('cancelPenaltyPoints').value);
    if(!Number.isInteger(penalty)||penalty<0||penalty>10){alert('Maç iptal cezası 0 ile 10 arasında olmalı.');return;}
    const values={allow_match_cancellation:$('allowMatchCancellation').checked,cancel_penalty_points:penalty};
    const {error}=await db.from('leagues').update(values).eq('id',activeLeague.id);
    if(error){alert(`Ayarlar kaydedilemedi: ${error.message}`);return;}
    Object.assign(activeLeague,values);alert('Maç iptali ayarları kaydedildi.');
  }

  async function saveMemberPenalty(userId) {
    const penalty=Number($(`penalty_${userId}`).value);
    if(!Number.isInteger(penalty)||penalty<0||penalty>1000){alert('Puan cezası 0 ile 1000 arasında olmalı.');return;}
    const {error}=await db.from('league_members').update({points_penalty:penalty}).eq('league_id',activeLeague.id).eq('user_id',userId);
    if(error){alert(`Puan cezası kaydedilemedi: ${error.message}`);return;}
    renderTab('settings');
  }

  async function cancelLeagueMatch(matchId) {
    if(!confirm('Bu maçı iptal etmek istiyor musun? Ayarlanan puan cezası iki takımdan da düşecek.'))return;
    const {error}=await db.rpc('cancel_league_match',{p_match_id:matchId});
    if(error){alert(`Maç iptal edilemedi: ${error.message}`);return;}
    renderFixtures();
  }

  async function generateSchedule() {
    if(activeLeague.fixtures_generated){alert('Fikstür zaten oluşturulmuş.');return;}
    const {data:members,error}=await db.from('league_members').select('user_id').eq('league_id',activeLeague.id).eq('status','approved');
    if(error){alert(error.message);return;}
    const participants=members.map(m=>m.user_id);
    if(participants.length<2){alert('Fikstür için en az iki onaylı takım gerekli.');return;}
    const legs=Number($('legs').value), rounds=roundRobin(participants,legs), rows=[];
    rounds.forEach((round,index)=>round.forEach(([home,away])=>rows.push({league_id:activeLeague.id,round_number:index+1,home_user_id:home,away_user_id:away})));
    const {error:insertError}=await db.from('matches').insert(rows);
    if(insertError){alert(`Fikstür kaydedilemedi: ${insertError.message}`);return;}
    const {error:updateError}=await db.from('leagues').update({games_per_pair:legs,fixtures_generated:true}).eq('id',activeLeague.id);
    if(updateError){alert(`Fikstür eklendi ama ayar güncellenemedi: ${updateError.message}`);return;}
    activeLeague.fixtures_generated=true;activeLeague.games_per_pair=legs;renderTab('fixtures');
  }

  function roundRobin(input, legs) {
    const teams=input.slice();if(teams.length%2)teams.push(null);const first=teams[0],rot=teams.slice(1),base=[];
    for(let r=0;r<teams.length-1;r++){const line=[first,...rot],matches=[];for(let i=0;i<line.length/2;i++){let a=line[i],b=line[line.length-1-i];if(a&&b){if((r+i)%2)[a,b]=[b,a];matches.push([a,b]);}}base.push(matches);rot.unshift(rot.pop());}
    const output=[];for(let leg=0;leg<legs;leg++)for(const round of base)output.push(round.map(([a,b])=>leg%2?[b,a]:[a,b]));return output;
  }

  async function saveLeagueInfo() {
    const name=$('editLeagueName').value.trim(), description=$('editLeagueDescription').value.trim();
    const {error}=await db.from('leagues').update({name,description}).eq('id',activeLeague.id);
    if(error){alert(error.message);return;}activeLeague.name=name;activeLeague.description=description;$('leagueName').textContent=name;$('leagueDescription').textContent=description;renderTab('settings');
  }

  async function saveResultMode(){const result_mode=$('resultMode').value;const {error}=await db.from('leagues').update({result_mode}).eq('id',activeLeague.id);if(error){alert(error.message);return;}activeLeague.result_mode=result_mode;alert('Onay yöntemi kaydedildi.');}

  async function resolveRequest(userId, approve){const {error}=await db.from('league_members').update({status:approve?'approved':'rejected'}).eq('league_id',activeLeague.id).eq('user_id',userId);if(error){alert(error.message);return;}renderRequests();}

  function openScoreEntry(matchId){activeMatchId=matchId;const mPromise=db.from('matches').select('*').eq('id',matchId).single();mPromise.then(({data,error})=>{if(error){alert(error.message);return;}db.from('profiles').select('user_id,team_name,username').in('user_id',[data.home_user_id,data.away_user_id]).then(({data:ps})=>{const map=new Map((ps||[]).map(p=>[p.user_id,p.team_name||p.username]));$('scoreMatchLabel').textContent=`${map.get(data.home_user_id)} — ${map.get(data.away_user_id)}`;$('homeLabel').textContent=map.get(data.home_user_id);$('awayLabel').textContent=map.get(data.away_user_id);$('homeScore').value=data.home_score??0;$('awayScore').value=data.away_score??0;$('scoreModal').classList.add('show');});});}

  async function saveScore(event){event.preventDefault();const {error}=await db.rpc('submit_match_result',{p_match_id:activeMatchId,p_home_score:Number($('homeScore').value),p_away_score:Number($('awayScore').value)});if(error){alert(error.message);return;}closeScoreEntry();renderFixtures();}
  async function confirmScore(matchId){const {error}=await db.rpc('confirm_match_result',{p_match_id:matchId});if(error){alert(error.message);return;}renderFixtures();}

  async function loadAdminPanel() {
    const target = $('adminContent');
    target.innerHTML = '<div class="message">Yönetim verileri yükleniyor…</div>';
    const [leagueResult, profileResult, memberResult] = await Promise.all([
      db.from('leagues').select('*').order('created_at', { ascending: false }),
      db.from('profiles').select('user_id,username,team_name,team_logo_url').order('username'),
      db.from('league_members').select('league_id,user_id,role,status,created_at')
    ]);
    const failure = leagueResult.error || profileResult.error || memberResult.error;
    if (failure) { target.innerHTML = `<div class="message">Admin verileri yüklenemedi: ${esc(failure.message)}</div>`; return; }
    const leagues = leagueResult.data || [], profiles = profileResult.data || [], members = memberResult.data || [];
    const people = new Map(profiles.map(profile => [profile.user_id, profile]));
    const pending = members.filter(member => member.status === 'pending');
    target.innerHTML = `<div class="cards"><div class="settings-card"><div class="eyebrow">TOPLAM LİG</div><h2>${leagues.length}</h2></div><div class="settings-card"><div class="eyebrow">KULLANICILAR</div><h2>${profiles.length}</h2></div><div class="settings-card"><div class="eyebrow">BEKLEYEN İSTEK</div><h2>${pending.length}</h2></div></div>
      <div class="settings-card"><h3>Bekleyen katılma istekleri</h3>${pending.length ? pending.map(member => {const league=leagues.find(row=>row.id===member.league_id);const profile=people.get(member.user_id);return `<div class="match" style="grid-template-columns:minmax(0,1fr) auto auto"><span>${esc(profile?.team_name||profile?.username||'Oyuncu')} · ${esc(league?.name||'Lig')}</span><button class="primary-btn" onclick="adminResolveRequest('${member.league_id}','${member.user_id}','approved')">Onayla</button><button class="match-action" onclick="adminResolveRequest('${member.league_id}','${member.user_id}','rejected')">Reddet</button></div>`}).join('') : '<p>Bekleyen istek yok.</p>'}</div>
      <div class="settings-card"><h3>Tüm ligler</h3>${leagues.length ? leagues.map(league => {const owner=people.get(league.owner_id);const count=members.filter(member=>member.league_id===league.id&&member.status==='approved').length;return `<div class="league-row" style="margin:10px 0"><span class="crest">${esc(league.name[0]?.toUpperCase()||'L')}</span><span class="league-info"><strong>${esc(league.name)}</strong><small>Kod: ${esc(league.code)} · Kurucu: ${esc(owner?.username||'Bilinmiyor')} · ${count} takım</small></span><button class="match-action" onclick="adminOpenLeague('${league.id}')">Aç</button><button class="match-action" onclick="adminDeleteLeague('${league.id}')">Sil</button></div>`}).join('') : '<p>Henüz lig yok.</p>'}</div>
      <div class="settings-card"><h3>Tüm kullanıcılar ve takımlar</h3>${profiles.length ? profiles.map(profile => `<div class="league-row" style="margin:10px 0"><span class="mini-crest">${profile.team_logo_url?`<img src="${esc(profile.team_logo_url)}" alt="">`:esc((profile.team_name||profile.username)[0]?.toUpperCase()||'T')}</span><span class="league-info"><strong>${esc(profile.username)}</strong><small>${esc(profile.team_name||'Takım adı eklenmemiş')}</small></span><button class="match-action" onclick="adminEditProfile('${profile.user_id}')">Düzenle</button></div>`).join('') : '<p>Kullanıcı yok.</p>'}</div>
      <div class="settings-card"><h3>Üye yönetimi</h3>${members.filter(member=>member.status==='approved'&&member.role!=='owner').map(member=>{const profile=people.get(member.user_id);const league=leagues.find(row=>row.id===member.league_id);return `<div class="league-row" style="margin:10px 0"><span class="league-info"><strong>${esc(profile?.team_name||profile?.username||'Oyuncu')}</strong><small>${esc(league?.name||'Lig')}</small></span><button class="match-action" onclick="adminRemoveMember('${member.league_id}','${member.user_id}')">Ligten çıkar</button></div>`}).join('')||'<p>Çıkarılabilecek üye yok.</p>'}</div>`;
  }

  async function adminResolveRequest(leagueId,userId,status){const {error}=await db.from('league_members').update({status}).eq('league_id',leagueId).eq('user_id',userId);if(error){alert(error.message);return;}await loadAdminPanel();}
  async function adminDeleteLeague(leagueId){if(!confirm('Bu ligi ve fikstürünü kalıcı olarak silmek istiyor musun?'))return;const {error}=await db.from('leagues').delete().eq('id',leagueId);if(error){alert(error.message);return;}await loadAdminPanel();}
  async function adminRemoveMember(leagueId,userId){if(!confirm('Bu takımı ligden çıkarmak istiyor musun?'))return;const {error}=await db.from('league_members').delete().eq('league_id',leagueId).eq('user_id',userId);if(error){alert(error.message);return;}await loadAdminPanel();}
  async function adminEditProfile(userId){const {data:profile,error:readError}=await db.from('profiles').select('username,team_name').eq('user_id',userId).single();if(readError){alert(readError.message);return;}const teamName=prompt(`${profile.username} takım adı:`,profile.team_name||'');if(teamName===null)return;const {error}=await db.from('profiles').update({team_name:teamName.trim()}).eq('user_id',userId);if(error){alert(error.message);return;}await loadAdminPanel();}
  async function adminOpenLeague(id){await openLeague(id);}

  async function boot() {
    if (!db) {
      setScreen('authScreen');
      setStatus('authStatus', 'Bağlantı anahtarı henüz eklenmedi. config.js içine Supabase Publishable key koyunca giriş açılacak.', true);
      return;
    }
    const {data:{session}}=await db.auth.getSession();
    if(session?.user) await enterApp(session.user); else setScreen('authScreen');
  }

  $('authForm').addEventListener('submit',submitAuth);
  $('authSwitch').addEventListener('click',()=>setAuthMode(authMode==='login'?'signup':'login'));
  $('profileForm').addEventListener('submit',submitProfile);
  $('profileEditForm').addEventListener('submit',submitProfileEdit);
  $('modal').querySelector('form').addEventListener('submit',submitLeagueModal);
  window.openModal=openModal;
  window.openProfileEdit=openProfileEdit;
  window.openLeague=openLeague;
  window.renderTab=renderTab;
  window.settingsHTML=settingsHTML;
  window.saveMatchRules=saveMatchRules;
  window.saveMemberPenalty=saveMemberPenalty;
  window.cancelLeagueMatch=cancelLeagueMatch;
  window.generateSchedule=generateSchedule;
  window.saveLeagueInfo=saveLeagueInfo;
  window.saveResultMode=saveResultMode;
  window.resolveRequest=resolveRequest;
  window.openScoreEntry=openScoreEntry;
  window.saveScore=saveScore;
  window.confirmScore=confirmScore;
  window.copyLeagueCode=()=>{navigator.clipboard?.writeText($('leagueCode').textContent);const button=document.querySelector('.copy-code');if(button){button.textContent='Kopyalandı';setTimeout(()=>button.textContent='Kopyala',1500);}};
  window.showLeague=showLeague;
  window.showHome=async()=>{activeLeague=null;setScreen('home');await loadHomeLeagues();window.scrollTo(0,0);};
  window.showAdmin=async()=>{const {data,error}=await db.rpc('is_admin');if(error||!data){alert('Bu hesap için admin yetkisi yok.');return;}setScreen('adminView');await loadAdminPanel();};
  window.adminResolveRequest=adminResolveRequest;
  window.adminDeleteLeague=adminDeleteLeague;
  window.adminRemoveMember=adminRemoveMember;
  window.adminEditProfile=adminEditProfile;
  window.adminOpenLeague=adminOpenLeague;
  window.pesLigSignOut=async()=>{await db.auth.signOut();currentUser=null;currentProfile=null;$('profileChip').classList.add('hidden');$('profileEditEntry').classList.add('hidden');$('signOut').classList.add('hidden');$('adminEntry').classList.add('hidden');setScreen('authScreen');};

  // Replace the prototype submit handlers with database-backed actions.
  window.submitLogin=async(event)=>{event.preventDefault();const action=$('modal').dataset.action;if(action==='create'){await submitLeagueModal(event);return;}if(action==='join'){await submitLeagueModal(event);return;}};
  window.createLeague=async()=>{};
  window.joinLeague=async()=>{};
  document.addEventListener('DOMContentLoaded',boot);
})();
