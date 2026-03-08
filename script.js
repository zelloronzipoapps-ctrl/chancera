/**
 * CAPTION - ASL Translation Script
 * Integrated with PeerJS, TensorFlow.js Handpose, and Web Speech API
 */

// --- Variables ---
let localStream, peer, dataConn, handDetector, recognition;
let isSignOn = false, isVoiceOn = false, myPeerId = null;
let isMicMuted = false, isCamOff = false, isRecording = false;
let isSignToSpeechOn = false, lastSpokenGesture = "", lastSpeechTime = 0;
let isFlashOn = false; 
let sessionLog = [], voices = [];
let currentFacingMode = "user"; 

// --- Cute Sound Effect ---
const bubbleSound = new Audio('bubble.mp3');
bubbleSound.volume = 0.5;

// --- DOM Elements ---
const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
const signCaption = document.getElementById('signCaption');       
const remoteSignCaption = document.getElementById('remoteSignCaption'); 
const speechCaption = document.getElementById('speechCaption');
const remoteSpeechCaption = document.getElementById('remoteSpeechCaption'); 
const statusDiv = document.getElementById('status');
const canvas = document.getElementById('overlayCanvas');
const copyIdBtn = document.getElementById('copyIdBtn');
const shareLinkBtn = document.getElementById('shareLinkBtn');
const chatLog = document.getElementById('chatLog');
const chatInput = document.getElementById('chatInput');
const remoteLoading = document.getElementById('remoteLoading');
const historyContent = document.getElementById('historyContent');
const voiceSelect = document.getElementById('voiceSelect');
const flashBtn = document.getElementById('toggleFlash');
const ctx = canvas.getContext('2d');

const splashScreen = document.getElementById('splash-screen');
const startAppBtn = document.getElementById('startAppBtn');

function updateStatus(msg) {
    if (statusDiv) statusDiv.textContent = msg;
    console.log(msg);
}

// --- VOICE INITIALIZATION ---
function loadVoices() {
    voices = window.speechSynthesis.getVoices();
    if (voiceSelect) {
        voiceSelect.innerHTML = '';
        voices.forEach((voice, i) => {
            const option = document.createElement('option');
            option.value = i;
            option.textContent = `${voice.name} (${voice.lang})`;
            if (voice.default || voice.lang === 'en-US') option.selected = true;
            voiceSelect.appendChild(option);
        });
    }
}

// Watch for voices being loaded by the OS
if (window.speechSynthesis.onvoiceschanged !== undefined) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
}

// --- SPLASH & INITIALIZATION ---
if (startAppBtn) {
    startAppBtn.addEventListener('click', async () => {
        splashScreen.classList.add('fade-out');
        if ("Notification" in window) {
            await Notification.requestPermission();
        }
        if (!localStream) startLocalVideo();
    });
}

// --- NOTIFICATION LOGIC ---
function showIncomingCallNotification(title, message) {
    if (Notification.permission === "granted") {
        bubbleSound.play().catch(e => console.log("Sound blocked"));
        navigator.serviceWorker.ready.then((registration) => {
            registration.showNotification(title, {
                body: message,
                icon: 'icon-512.png',
                tag: 'incoming-call',
                renotify: true,
                silent: true,
                actions: [
                    { action: 'join', title: 'Call (Auto-Join)' },
                    { action: 'close', title: 'Dismiss' }
                ]
            });
        });
    }
}

// --- FLASH / TORCH LOGIC ---
async function toggleFlash() {
    if (!localStream) return;
    const track = localStream.getVideoTracks()[0];
    const capabilities = track.getCapabilities();
    if (!capabilities.torch) return;

    try {
        isFlashOn = !isFlashOn;
        await track.applyConstraints({ advanced: [{ torch: isFlashOn }] });
        flashBtn.classList.toggle('active', isFlashOn);
    } catch (e) { console.error(e); }
}

function updateFlashButtonVisibility() {
    if (!localStream) return;
    const track = localStream.getVideoTracks()[0];
    const capabilities = track.getCapabilities();
    if (flashBtn) flashBtn.style.display = capabilities.torch ? "flex" : "none";
}

// --- FLOATING CONTROL TOGGLES (MIC & CAM) ---
document.getElementById('toggleMic').addEventListener('click', (e) => {
    isMicMuted = !isMicMuted;
    if (localStream) {
        localStream.getAudioTracks()[0].enabled = !isMicMuted;
    }
    const btn = e.currentTarget;
    btn.classList.toggle('off', isMicMuted);
    btn.innerHTML = isMicMuted ? "🚫" : "🎙️";
    updateStatus(isMicMuted ? "Microphone Muted" : "Microphone On");
});

document.getElementById('toggleCam').addEventListener('click', (e) => {
    isCamOff = !isCamOff;
    if (localStream) {
        localStream.getVideoTracks()[0].enabled = !isCamOff;
    }
    const btn = e.currentTarget;
    btn.classList.toggle('off', isCamOff);
    btn.innerHTML = isCamOff ? "✖" : "📷";
    updateStatus(isCamOff ? "Camera Stopped" : "Camera On");
});

// --- CAMERA SWITCH LOGIC ---
async function switchCamera() {
    if (!localStream) return;
    if (isFlashOn) await toggleFlash();

    currentFacingMode = (currentFacingMode === "user") ? "environment" : "user";
    localVideo.classList.toggle('no-mirror', currentFacingMode === "environment");
    canvas.classList.toggle('no-mirror', currentFacingMode === "environment");

    try {
        const videoTrack = localStream.getVideoTracks()[0];
        videoTrack.stop(); 

        const newStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: currentFacingMode },
            audio: true
        });

        const newVideoTrack = newStream.getVideoTracks()[0];
        
        if (peer && peer.connections) {
            Object.values(peer.connections).forEach(conns => {
                conns.forEach(conn => {
                    if (conn.peerConnection) {
                        const sender = conn.peerConnection.getSenders().find(s => s.track.kind === 'video');
                        if (sender) sender.replaceTrack(newVideoTrack);
                    }
                });
            });
        }

        localStream.removeTrack(videoTrack);
        localStream.addTrack(newVideoTrack);
        localVideo.srcObject = localStream;
        localStream.getAudioTracks()[0].enabled = !isMicMuted;
        
        setTimeout(updateFlashButtonVisibility, 500);
    } catch (e) { updateStatus("Error: " + e.message); }
}

// --- PEERJS LOGIC ---
function initPeer() {
    peer = new Peer(); 

    peer.on('open', (id) => {
        myPeerId = id;
        updateStatus("ID: " + id);
        copyIdBtn.style.display = "inline-block";
        shareLinkBtn.style.display = "inline-block";

        const roomToJoin = new URLSearchParams(window.location.search).get('room');
        if (roomToJoin) setTimeout(() => handleJoinCall(roomToJoin), 2000);
    });

    peer.on('connection', (conn) => {
        dataConn = conn;
        setupDataListeners();
    });

    peer.on('call', (call) => {
        if (document.visibilityState !== 'visible') {
            showIncomingCallNotification("CAPTION IS READY", "Someone is calling you!");
        }
        remoteLoading.style.display = "block";
        call.answer(localStream);
        call.on('stream', (remoteStream) => {
            remoteLoading.style.display = "none";
            remoteVideo.srcObject = remoteStream;
            document.getElementById('endCall').disabled = false;
        });
    });
}

function handleJoinCall(targetId) {
    updateStatus("Connecting...");
    remoteLoading.style.display = "block";
    dataConn = peer.connect(targetId);
    setupDataListeners();
    const call = peer.call(targetId, localStream);
    call.on('stream', (remoteStream) => {
        remoteLoading.style.display = "none";
        remoteVideo.srcObject = remoteStream;
        document.getElementById('endCall').disabled = false;
    });
}

function setupDataListeners() {
    dataConn.on('data', (data) => {
        if (data.type === 'sign') remoteSignCaption.textContent = data.value;
        if (data.type === 'speech') remoteSpeechCaption.textContent = data.value;
        if (data.type === 'chat') appendMessage("Remote", data.value);
    });
}

// --- BUTTONS & UTILS ---
document.getElementById('switchCam').addEventListener('click', switchCamera);
if (flashBtn) flashBtn.addEventListener('click', toggleFlash);

document.getElementById('shareLinkBtn').addEventListener('click', () => {
    const inviteLink = `${window.location.origin}${window.location.pathname}?room=${myPeerId}`;
    navigator.clipboard.writeText(inviteLink);
    alert("Link copied!");
});

function initTheme() {
    const btn = document.getElementById('themeToggle');
    const apply = (t) => {
        document.documentElement.setAttribute('data-theme', t);
        localStorage.setItem('caption-theme', t);
        if (btn) btn.textContent = t === 'dark' ? "☀️ Light" : "🌙 Dark";
    };
    apply(localStorage.getItem('caption-theme') || "light");
    btn?.addEventListener('click', () => apply(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'));
}

function speakGesture(gesture) {
    // Only speak if Sign-to-Speech is toggled ON
    if (!isSignToSpeechOn || !gesture) return;
    
    const utterance = new SpeechSynthesisUtterance(gesture);
    const selectedVoiceIndex = voiceSelect.value;
    if (voices[selectedVoiceIndex]) {
        utterance.voice = voices[selectedVoiceIndex];
    }
    window.speechSynthesis.speak(utterance);
}

function appendMessage(sender, text) {
    const msgEl = document.createElement('p');
    msgEl.innerHTML = `<b>${sender}:</b> ${text}`;
    chatLog.appendChild(msgEl);
    chatLog.scrollTop = chatLog.scrollHeight;
}

function sendChatMessage() {
    const message = chatInput.value.trim();
    if (message && dataConn?.open) {
        dataConn.send({ type: 'chat', value: message });
        appendMessage("You", message);
        chatInput.value = "";
    }
}

// --- AI ENGINE ---
async function initHandDetection() {
    try {
        const model = handPoseDetection.SupportedModels.MediaPipeHands;
        handDetector = await handPoseDetection.createDetector(model, { runtime: 'tfjs', modelType: 'full' });
        updateStatus("AI Active!");
    } catch (err) { updateStatus("AI Error"); }
}

async function detectHands() {
    if (!isSignOn || !handDetector || !localVideo) return;
    if (localVideo.readyState === 4) {
        if (canvas.width !== localVideo.videoWidth) {
            canvas.width = localVideo.videoWidth;
            canvas.height = localVideo.videoHeight;
        }
        const hands = await handDetector.estimateHands(localVideo);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (hands?.length > 0) {
            const gesture = detectGesture(hands[0].keypoints);
            if (gesture) {
                signCaption.textContent = gesture;
                if (dataConn?.open) dataConn.send({ type: 'sign', value: gesture });
                speakGesture(gesture);
            }
        }
    }
    requestAnimationFrame(detectHands);
}

function detectGesture(posList) {
    const finger_tip = [8, 12, 16, 20], finger_pip = [7, 11, 15, 19];
    let count = 0;
    for (let i = 0; i < 4; i++) if (posList[finger_tip[i]].y < posList[finger_pip[i]].y) count++;
    if (count === 4) return "HI";
    if (posList[4].y < posList[3].y && count === 0) return "A";
    return null;
}

// --- TOGGLES ---
document.getElementById('toggleSign').addEventListener('click', (e) => {
    isSignOn = !isSignOn;
    e.target.style.background = isSignOn ? "var(--brand-blue)" : "";
    if (isSignOn) detectHands();
});

document.getElementById('toggleSignToSpeech').addEventListener('click', (e) => {
    isSignToSpeechOn = !isSignToSpeechOn;
    e.target.textContent = `🔊 Sign-to-Speech: ${isSignToSpeechOn ? 'ON' : 'OFF'}`;
    e.target.style.background = isSignToSpeechOn ? "#27ae60" : "#9C27B0";
});

document.getElementById('sendChat').addEventListener('click', sendChatMessage);
document.getElementById('endCall').addEventListener('click', () => location.reload());

async function startLocalVideo() {
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: true });
        localVideo.srcObject = localStream;
        initTheme(); 
        initPeer();
        initHandDetection();
        loadVoices(); // Initial load attempt
        setTimeout(updateFlashButtonVisibility, 1000);
    } catch (e) { updateStatus("Camera Error"); }
}

// --- MOBILE APP DOWNLOAD LOGIC ---
function initDownloadButton() {
    const downloadBtn = document.getElementById('downloadAppBtn');
    if (!downloadBtn) return;

    // Detection for Android or iOS
    const userAgent = navigator.userAgent || navigator.vendor || window.opera;
    const isAndroid = /android/i.test(userAgent);
    const isIOS = /iPad|iPhone|iPod/.test(userAgent) && !window.MSStream;

    // Only show button if on a mobile device
    if (isAndroid || isIOS) {
        downloadBtn.style.display = "block";
        downloadBtn.onclick = () => {
            if (isAndroid) {
                // Link to your Google Play Store page
                window.open("https://play.google.com/store/apps/details?id=YOUR_APP_ID", "_blank");
            } else {
                // Link to your Apple App Store page
                window.open("https://apps.apple.com/app/YOUR_APP_ID", "_blank");
            }
        };
    }
}

// Run the check as soon as the page is ready
window.addEventListener('DOMContentLoaded', initDownloadButton);