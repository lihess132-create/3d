import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  PenTool, MousePointer2, Move, Rotate3d, Maximize2, Waves, Eraser,
  Layers, Sliders, Palette, Sparkles, Grid3x3, Eye, EyeOff, Trash2,
  Plus, Undo2, Redo2, Download, Upload, Save, X, ChevronLeft, ChevronRight,
  Box, Sun, Check, RefreshCw, Gamepad2, Settings, Bone, Triangle, Pipette,
  Globe, AlertTriangle, Play, Pause, Hammer, PaintBucket, Scissors, Wand2,
  FlipHorizontal2, ShieldAlert, FileJson, Camera
} from 'lucide-react';
import {
  CROSS_SECTIONS, ENV_PRESETS, HARD_TRI_CAP, I18N, MATERIAL_PRESETS,
  PALETTES, SOFT_TRI_WARN, clamp, hexToRgb, hsvToRgb, rgbToHex, rgbToHsv, uid,
} from './data/constants.js';
import {
  applyGentleLaplacian, buildExtrudedShapeGeometry, buildStrokeGeometry, buildWeldedVertexHash,
  computeCapsuleSkinWeights, disposeMeshResources, ensureNonIndexed,
  evalFalloff, generateAutoRigBones, getTriCount, repairMissingSkinWeights, safeDeleteTriangles,
  subdivideGeometry1x, applyLocalLaplacian, smoothWeldedNormals,
} from './utils/geometry.js';
import { dbLoad, dbSave } from './utils/storage.js';
import { evaluateModifierStack } from './utils/modifiers.js';
import StudioErrorBoundary from './components/StudioErrorBoundary.jsx';

// ============================================================================

function disposeModifierBases(engine, root) {
  root?.traverse((child) => {
    const base = engine.modifierBaseGeometries.get(child.uuid);
    if (base && base !== child.geometry) base.dispose();
    engine.modifierBaseGeometries.delete(child.uuid);
  });
}

function AetherFormStudio() {
  const [lang, setLang] = useState(() => localStorage.getItem('af3_lang') || 'ar');
  const t = I18N[lang] || I18N.ar;
  const isRTL = lang === 'ar';

  const [settings, setSettings] = useState({
    legacyMode: false,
    stylusOnly: false,
    showGrid: true,
    gridDensity: 32,
    showBones: true,
    showAxes: true,
    shadows: true,
    autoNormalize: true,
  });

  useEffect(() => {
    localStorage.setItem('af3_lang', lang);
    document.documentElement.dir = isRTL ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang, isRTL]);

  // Empty viewport state
  const [hasInteracted, setHasInteracted] = useState(false);
  const [saveStatus, setSaveStatus] = useState('saved');
  const [webglLost, setWebglLost] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [diagnostics, setDiagnostics] = useState([]);

  // Panels & Modals
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState('tool'); // tool | sculpt | topo | bones | color | scene | render
  const [showShapeMenu, setShowShapeMenu] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showJoystick, setShowJoystick] = useState(true);
  const [joystickMode, setJoystickMode] = useState('rotate');
  const [transparentPng, setTransparentPng] = useState(false);

  // Tools
  const [tool, setTool] = useState('draw'); // draw | sculpt | select | mesh | bone | pose | weight | eyedropper | erase
  const [planeMode, setPlaneMode] = useState('camera'); // camera | surface | xz | xy | yz
  const [mirror, setMirror] = useState({ x: true, y: false, z: false, offset: 0, showPlane: false });
  const [envPreset, setEnvPreset] = useState('studio');
  const [isOrtho, setIsOrtho] = useState(false);
  const [importProgress, setImportProgress] = useState(null);
  const [layers, setLayers] = useState([{ id: 'layer-main', name: 'Sketch', visible: true, locked: false }, { id: 'layer-sculpt', name: 'Sculpt', visible: true, locked: false }]);
  const [activeLayerId, setActiveLayerId] = useState('layer-sculpt');

  // Draw-to-3D parameters
  const [drawOpts, setDrawOpts] = useState({
    crossSection: 'round',
    radius: 0.065,
    depth: 1.0,
    taperStart: 0.2,
    taperEnd: 0.25,
    stabilization: 0.35,
    subdivisions: 8,
    shapeDepth: 0.35,
    shapeBevel: 0.02,
  });

  // Sculpt parameters
  const [sculptMode, setSculptMode] = useState('add'); // add | carve | erase | smooth | flatten | crease | inflate | grab | paint
  const [sculptOpts, setSculptOpts] = useState({
    radius: 0.45,
    strength: 0.08,
    falloff: 'smooth',
    pressureSize: true,
    pressureStrength: true,
  });
  const [triangleTarget, setTriangleTarget] = useState(100000);

  // Topology overlays
  const [topoOpts, setTopoOpts] = useState({ wire: false, cage: false, autoTris: false, opacity: 0.35, smoothFactor: 0.25 });
  const [modifierRevision, setModifierRevision] = useState(0);
  const [modifierType, setModifierType] = useState('subdivision');

  // Auto-rig & Pose & Keyframes
  const [rigTemplate, setRigTemplate] = useState('humanoid');
  const [weightSharpness, setWeightSharpness] = useState(2.5);
  const [sideMask, setSideMask] = useState(true);
  const [bonesMeta, setBonesMeta] = useState([]);
  const [selectedBoneId, setSelectedBoneId] = useState(null);
  const [mirrorPose, setMirrorPose] = useState(true);
  const [keyframes, setKeyframes] = useState([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [animDuration, setAnimDuration] = useState(2.0);
  const [weightHeatmap, setWeightHeatmap] = useState(false);

  // Color & PBR
  const [activeColor, setActiveColor] = useState('#4f8cff');
  const [metalness, setMetalness] = useState(0.1);
  const [roughness, setRoughness] = useState(0.45);
  const [emissiveInt, setEmissiveInt] = useState(0);
  const [opacity, setOpacity] = useState(1);
  const [recentColors, setRecentColors] = useState(['#4f8cff', '#22d3ee', '#e11d48', '#f59e0b', '#10b981', '#e6b89c']);

  // Scene meta & Selection & Telemetry
  const [objectsMeta, setObjectsMeta] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedFaces, setSelectedFaces] = useState([]);
  const [telemetry, setTelemetry] = useState({ fps: 60, tris: 0, verts: 0, calls: 0 });
  const [historyInfo, setHistoryInfo] = useState({ canUndo: false, canRedo: false });

  // Refs strictly outside React render loop
  const mountRef = useRef(null);
  const fileInputRef = useRef(null);
  const svCanvasRef = useRef(null);
  const engineRef = useRef({
    renderer: null, scene: null, perspCam: null, orthoCam: null, activeCam: null,
    controls: null, envRT: null, keyLight: null, fillLight: null,
    grid: null, axes: null, mirrorPlane: null, brushRing: null, mirrorRing: null,
    wireOverlay: null, cageOverlay: null, triHighlight: null,
    skeletonHelper: null, bonesGroup: new THREE.Group(),
    bonesMap: new Map(), boneGizmos: new Map(), rootBones: [],
    objectsMap: new Map(), modifierBaseGeometries: new Map(), previewGroup: new THREE.Group(),
    activePointers: new Map(),
    isDrawing: false, isSculpting: false,
    currentPts: [], currentShapePts: [], stabPos: null,
    twoFingerTap: null,
    sculptHash: null, sculptTarget: null, sculptStartPos: null, sculptStartMap: new Map(), sculptGrabOrigin: null, sculptGrabPlane: null,
    sculptGeometryStartMap: new Map(),
    undoStack: [], redoStack: [],
    playTime: 0,
    lastSculptAt: 0,
    sculptLastWorldPt: null,
    // synced refs
    toolRef: 'draw', planeModeRef: 'camera', mirrorRef: { x: true, y: false, z: false, offset: 0, showPlane: false },
    drawOptsRef: drawOpts, sculptModeRef: sculptMode, sculptOptsRef: sculptOpts,
    colorRef: '#4f8cff', metalRef: 0.1, roughRef: 0.45, emisRef: 0, opacRef: 1,
    selectedIdRef: null, selectedBoneIdRef: null, settingsRef: settings,
    isPlayingRef: false, keyframesRef: [], animDurationRef: 2.0,
    activeLayerIdRef: 'layer-sculpt', layersRef: [{ id: 'layer-main', visible: true, locked: false }, { id: 'layer-sculpt', visible: true, locked: false }],
  });
  const selectedModifierMesh = useMemo(() => {
    const root = selectedId ? engineRef.current.objectsMap.get(selectedId) : null;
    if (root?.isMesh) return root;
    let mesh = null;
    root?.traverse((child) => { if (!mesh && child.isMesh) mesh = child; });
    return mesh;
  }, [selectedId, modifierRevision]);

  useEffect(() => { engineRef.current.toolRef = tool; }, [tool]);
  useEffect(() => { engineRef.current.planeModeRef = planeMode; }, [planeMode]);
  useEffect(() => { engineRef.current.mirrorRef = mirror; }, [mirror]);
  useEffect(() => { engineRef.current.drawOptsRef = drawOpts; }, [drawOpts]);
  useEffect(() => { engineRef.current.sculptModeRef = sculptMode; }, [sculptMode]);
  useEffect(() => { engineRef.current.sculptOptsRef = sculptOpts; }, [sculptOpts]);
  useEffect(() => { engineRef.current.colorRef = activeColor; }, [activeColor]);
  useEffect(() => { engineRef.current.metalRef = metalness; }, [metalness]);
  useEffect(() => { engineRef.current.roughRef = roughness; }, [roughness]);
  useEffect(() => { engineRef.current.emisRef = emissiveInt; }, [emissiveInt]);
  useEffect(() => { engineRef.current.opacRef = opacity; }, [opacity]);
  useEffect(() => { engineRef.current.selectedIdRef = selectedId; }, [selectedId]);
  useEffect(() => { engineRef.current.selectedBoneIdRef = selectedBoneId; }, [selectedBoneId]);
  useEffect(() => { engineRef.current.settingsRef = settings; }, [settings]);
  useEffect(() => { engineRef.current.isPlayingRef = isPlaying; }, [isPlaying]);
  useEffect(() => { engineRef.current.keyframesRef = keyframes; }, [keyframes]);
  useEffect(() => { engineRef.current.animDurationRef = animDuration; }, [animDuration]);
  useEffect(() => {
    engineRef.current.activeLayerIdRef = activeLayerId;
    engineRef.current.layersRef = layers;
  }, [activeLayerId, layers]);

  const logError = useCallback((msg) => {
    setDiagnostics((d) => [{ id: uid('err'), time: new Date().toLocaleTimeString(), msg }, ...d.slice(0, 19)]);
  }, []);

  const toast = useCallback((msg, type = 'info') => {
    if (type === 'error') logError(msg);
    const id = uid('tst');
    setToasts((p) => [...p.slice(-3), { id, msg, type }]);
    setTimeout(() => setToasts((p) => p.filter((x) => x.id !== id)), 3500);
  }, [logError]);

  const pushColorHistory = useCallback((hex) => {
    setRecentColors((p) => [hex.toLowerCase(), ...p.filter((c) => c.toLowerCase() !== hex.toLowerCase())].slice(0, 10));
  }, []);

  const refreshSceneMeta = useCallback(() => {
    const eng = engineRef.current;
    const list = [];
    let tris = 0, verts = 0;
    eng.objectsMap.forEach((obj, id) => {
      let ot = 0, ov = 0;
      let isSkinned = false;
      obj.traverse((c) => {
        if (c.isSkinnedMesh) isSkinned = true;
        if (c.isMesh && c.geometry) {
          ot += getTriCount(c.geometry);
          ov += c.geometry.attributes.position?.count || 0;
        }
      });
      tris += ot; verts += ov;
      list.push({ id, name: obj.userData.name || id, kind: obj.userData.kind || 'primitive', visible: obj.visible, isSkinned, tris: ot, verts: ov });
    });
    setObjectsMeta(list);
    setTelemetry((p) => ({ ...p, tris, verts }));
    setSaveStatus('unsaved');
  }, []);

  const assignImportedColorLayers = useCallback((root) => {
    if (!root) return;
    const colorGroups = new Map();
    root.traverse((child) => {
      if (!child.isMesh) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      let colorHex = '#cbd5e1';
      let colorName = '';
      for (const mat of materials) {
        if (!mat) continue;
        if (mat.color?.isColor) {
          colorHex = `#${mat.color.getHexString()}`;
          colorName = mat.name || '';
          break;
        }
        if (mat.name) { colorName = mat.name; break; }
      }
      if (!colorName && child.geometry?.attributes?.color) {
        const col = child.geometry.attributes.color;
        const c = new THREE.Color(col.getX(0), col.getY(0), col.getZ(0));
        colorHex = `#${c.getHexString()}`;
        colorName = 'Vertex Colors';
      }
      const key = colorName ? `${colorName}|${colorHex}` : colorHex;
      if (!colorGroups.has(key)) {
        colorGroups.set(key, {
          key,
          name: colorName || colorHex.toUpper(),
          color: colorHex,
          meshes: [],
        });
      }
      colorGroups.get(key).meshes.push(child);
    });

    if (colorGroups.size <= 1) return;
    setLayers((current) => {
      const next = [...current];
      colorGroups.forEach((group) => {
        let layer = next.find((item) => item.importColorKey === group.key);
        if (!layer) {
          const id = uid('layer-color');
          layer = { id, name: group.name || group.color.toUpperCase(), visible: true, locked: false, importColorKey: group.key, color: group.color };
          next.push(layer);
        }
        group.meshes.forEach((mesh) => { mesh.userData.layerId = layer.id; });
      });
      return next;
    });
  }, []);

  const refreshBonesMeta = useCallback(() => {
    const arr = [];
    engineRef.current.bonesMap.forEach((b, id) => {
      arr.push({ id, name: b.name, rot: [b.rotation.x, b.rotation.y, b.rotation.z], isLeft: b.name.startsWith('L_'), isRight: b.name.startsWith('R_') });
    });
    setBonesMeta(arr);
  }, []);

  const pushHistory = useCallback((cmd) => {
    const eng = engineRef.current;
    eng.undoStack.push(cmd);
    if (eng.undoStack.length > 30) eng.undoStack.shift()?.dispose?.();
    eng.redoStack.forEach((entry) => entry.dispose?.());
    eng.redoStack = [];
    setHistoryInfo({ canUndo: true, canRedo: false });
    setSaveStatus('unsaved');
  }, []);

  const handleUndo = useCallback(() => {
    const eng = engineRef.current;
    if (!eng.undoStack.length) return;
    const cmd = eng.undoStack.pop();
    cmd.undo();
    eng.redoStack.push(cmd);
    setHistoryInfo({ canUndo: eng.undoStack.length > 0, canRedo: true });
    refreshSceneMeta();
  }, [refreshSceneMeta]);

  const handleRedo = useCallback(() => {
    const eng = engineRef.current;
    if (!eng.redoStack.length) return;
    const cmd = eng.redoStack.pop();
    cmd.redo();
    eng.undoStack.push(cmd);
    setHistoryInfo({ canUndo: true, canRedo: eng.redoStack.length > 0 });
    refreshSceneMeta();
  }, [refreshSceneMeta]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
      } else if (event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);
  const applyEnvPreset = useCallback((presetId) => {
    const eng = engineRef.current;
    if (!eng.renderer || !eng.scene) return;
    const p = ENV_PRESETS.find((x) => x.id === presetId) || ENV_PRESETS[0];
    eng.scene.background = new THREE.Color(p.bg);
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 128;
    const ctx = cv.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, p.top); g.addColorStop(0.55, p.mid); g.addColorStop(1, p.bot);
    ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 128);
    const tex = new THREE.CanvasTexture(cv);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(eng.renderer);
    const rt = pmrem.fromEquirectangular(tex);
    if (eng.envRT) eng.envRT.dispose();
    eng.envRT = rt;
    eng.scene.environment = rt.texture;
    tex.dispose(); pmrem.dispose();
    if (eng.keyLight) { eng.keyLight.color = new THREE.Color(p.key); eng.keyLight.intensity = p.keyInt; }
    if (eng.fillLight) eng.fillLight.intensity = p.fillInt;
    setEnvPreset(presetId);
  }, []);

  const rebuildSkeletonHelper = useCallback(() => {
    const eng = engineRef.current;
    if (eng.skeletonHelper) {
      eng.scene.remove(eng.skeletonHelper);
      eng.skeletonHelper.dispose?.();
      eng.skeletonHelper = null;
    }
    if (eng.rootBones.length > 0) {
      const sh = new THREE.SkeletonHelper(eng.rootBones[0]);
      sh.material.depthTest = false;
      sh.renderOrder = 998;
      eng.scene.add(sh);
      eng.skeletonHelper = sh;
    }
  }, []);

  const registerBoneVisual = useCallback((bone, boneId) => {
    const eng = engineRef.current;
    bone.userData.boneId = boneId;
    eng.bonesMap.set(boneId, bone);
    const g = new THREE.OctahedronGeometry(0.08, 0);
    const m = new THREE.MeshBasicMaterial({ color: 0xa78bfa, transparent: true, opacity: 0.9, depthTest: false });
    const marker = new THREE.Mesh(g, m);
    marker.renderOrder = 999;
    marker.userData = { kind: 'boneGizmo', boneId };
    bone.add(marker);
    eng.boneGizmos.set(boneId, marker);
  }, []);

  // Update visual wireframe & deep bounding cage overlays
  const refreshOverlays = useCallback(() => {
    const eng = engineRef.current;
    if (!eng.scene) return;
    if (eng.wireOverlay) {
      eng.scene.remove(eng.wireOverlay);
      eng.wireOverlay.traverse?.((child) => {
        child.geometry?.dispose();
        if (child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((mat) => mat.dispose());
        }
      });
      eng.wireOverlay = null;
    }
    if (eng.cageOverlay) { eng.scene.remove(eng.cageOverlay); disposeMeshResources(eng.cageOverlay); eng.cageOverlay = null; }

    const root = selectedId ? eng.objectsMap.get(selectedId) : null;
    const meshes = [];
    if (root?.isMesh) meshes.push(root);
    if (root) root.traverse((child) => { if (child.isMesh && child !== root) meshes.push(child); });
    if (!meshes.length) return;
    if (topoOpts.wire || topoOpts.autoTris) {
      const group = new THREE.Group();
      group.userData.kind = 'topologyOverlay';
      meshes.forEach((mesh) => {
        if (!mesh.geometry?.attributes?.position) return;
        const wg = new THREE.WireframeGeometry(mesh.geometry);
        const wm = new THREE.LineBasicMaterial({
          color: topoOpts.autoTris ? 0x22d3ee : 0xffffff,
          transparent: true,
          opacity: topoOpts.opacity,
          depthTest: false,
          depthWrite: false,
        });
        const line = new THREE.LineSegments(wg, wm);
        line.renderOrder = 998;
        line.applyMatrix4(mesh.matrixWorld);
        group.add(line);
      });
      eng.scene.add(group);
      eng.wireOverlay = group;
    }
    if (topoOpts.cage) {
      const box = new THREE.Box3().setFromObject(root);
      const helper = new THREE.Box3Helper(box, 0x4f8cff);
      helper.material.transparent = true;
      helper.material.opacity = clamp(topoOpts.opacity, 0.15, 1);
      eng.scene.add(helper);
      eng.cageOverlay = helper;
    }
  }, [selectedId, topoOpts]);

  useEffect(() => { refreshOverlays(); }, [refreshOverlays]);

  // ============================================================================
  // 9. INITIALIZE THREE.JS STUDIO ENGINE (DECOUPLED)
  // ============================================================================

  useEffect(() => {
    THREE.ColorManagement.enabled = true;
    const container = mountRef.current;
    if (!container) return;
    const eng = engineRef.current;
    let cancelled = false;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !settings.legacyMode,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      logError(`WebGL init failed: ${err.message}`);
      setWebglLost(true);
      return;
    }

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    renderer.setPixelRatio(settings.legacyMode ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = settings.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);
    eng.renderer = renderer;

    const onLost = (e) => { e.preventDefault(); setWebglLost(true); };
    const onRestored = () => { setWebglLost(false); applyEnvPreset('studio'); };
    renderer.domElement.addEventListener('webglcontextlost', onLost);
    renderer.domElement.addEventListener('webglcontextrestored', onRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0D0F14');
    eng.scene = scene;

    const persp = new THREE.PerspectiveCamera(45, w / h, 0.05, 250);
    persp.position.set(3.8, 2.3, 5.0);
    const asp = w / h;
    const ortho = new THREE.OrthographicCamera(-4 * asp, 4 * asp, 4, -4, 0.05, 250);
    eng.perspCam = persp; eng.orthoCam = ortho; eng.activeCam = persp;

    const controls = new OrbitControls(persp, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.target.set(0, 0.8, 0);
    controls.update();
    eng.controls = controls;

    const keyLight = new THREE.DirectionalLight('#FFF7ED', 2.2);
    keyLight.position.set(5, 7, 5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    scene.add(keyLight);
    eng.keyLight = keyLight;

    const fillLight = new THREE.HemisphereLight('#93C5FD', '#1E293B', 0.85);
    scene.add(fillLight);
    eng.fillLight = fillLight;

    const grid = new THREE.GridHelper(16, 16, 0x2c3648, 0x1a202c);
    scene.add(grid); eng.grid = grid;

    const axes = new THREE.AxesHelper(2.0);
    scene.add(axes); eng.axes = axes;

    const mirrorPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 6),
      new THREE.MeshBasicMaterial({ color: 0x4f8cff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false })
    );
    mirrorPlane.rotation.y = Math.PI * 0.5;
    mirrorPlane.visible = false;
    scene.add(mirrorPlane);
    eng.mirrorPlane = mirrorPlane;

    const makeRing = (col) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(0.88, 1.0, 32),
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthTest: false })
      );
      m.visible = false; m.renderOrder = 999;
      return m;
    };
    const brushRing = makeRing(0x22d3ee);
    const mirrorRing = makeRing(0xf59e0b);
    scene.add(brushRing, mirrorRing);
    eng.brushRing = brushRing; eng.mirrorRing = mirrorRing;

    eng.bonesGroup.userData.kind = 'rigBones';
    scene.add(eng.previewGroup, eng.bonesGroup);
    applyEnvPreset('studio');

    const restoreProject = async () => {
      try {
        const project = await dbLoad('current');
        if (cancelled || !project?.data || eng.objectsMap.size) return;
        const restored = await new THREE.ObjectLoader().parseAsync(project.data);
        if (cancelled || eng.objectsMap.size) return;
        restored.updateMatrixWorld(true);
        restored.traverse((child) => {
          const baseData = child.userData?.modifierBaseGeometry;
          if (!child.isMesh || !baseData) return;
          let baseGeometry;
          try {
            baseGeometry = new THREE.BufferGeometryLoader().parse(baseData);
            const evaluated = evaluateModifierStack(baseGeometry, child.userData.modifiers || []);
            child.geometry.dispose();
            child.geometry = evaluated;
            eng.modifierBaseGeometries.set(child.uuid, baseGeometry);
          } catch (error) {
            baseGeometry?.dispose();
            delete child.userData.modifiers;
            toast(error.message, 'error');
          }
          delete child.userData.modifierBaseGeometry;
        });
        let repairedRigs = 0;
        restored.traverse((child) => {
          if (repairMissingSkinWeights(child, weightSharpness, sideMask)) repairedRigs++;
        });

        const savedRoots = [...restored.children];
        savedRoots.forEach((root) => {
          if (root.userData?.id) {
            eng.scene.add(root);
            eng.objectsMap.set(root.userData.id, root);
          } else if (root.userData?.kind === 'rigBones') {
            while (root.children.length) eng.bonesGroup.add(root.children[0]);
          }
        });

        const bones = [];
        eng.scene.traverse((child) => {
          if (!child.isBone || !child.userData?.boneId) return;
          bones.push(child);
          const marker = child.children.find((item) => item.userData?.kind === 'boneGizmo');
          if (marker) {
            eng.bonesMap.set(child.userData.boneId, child);
            eng.boneGizmos.set(child.userData.boneId, marker);
          } else {
            registerBoneVisual(child, child.userData.boneId);
          }
        });
        eng.rootBones = bones.filter((bone) => !bone.parent?.isBone);
        rebuildSkeletonHelper();
        setKeyframes(Array.isArray(project.keyframes) ? project.keyframes : []);
        const selected = eng.objectsMap.has(project.selectedId) ? project.selectedId : eng.objectsMap.keys().next().value;
        setSelectedId(selected || null);
        setHasInteracted(eng.objectsMap.size > 0);
        refreshSceneMeta();
        refreshBonesMeta();
        setSaveStatus('saved');
        if (repairedRigs) toast(t.rigWeightsRestored, 'warning');
      } catch (error) {
        if (!cancelled) toast(error.message, 'error');
      }
    };
    void restoreProject();

    const onResize = () => {
      const nw = container.clientWidth || window.innerWidth;
      const nh = container.clientHeight || window.innerHeight;
      persp.aspect = nw / nh; persp.updateProjectionMatrix();
      const na = nw / nh;
      ortho.left = -4 * na; ortho.right = 4 * na; ortho.updateProjectionMatrix();
      renderer.setSize(nw, nh);
    };
    window.addEventListener('resize', onResize);

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const setRay = (cx, cy) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.x = ((cx - r.left) / r.width) * 2 - 1;
      ndc.y = -((cy - r.top) / r.height) * 2 + 1;
      raycaster.setFromCamera(ndc, eng.activeCam);
    };

    const getDrawHit = (cx, cy) => {
      setRay(cx, cy);
      if (eng.planeModeRef === 'surface') {
        const targets = Array.from(eng.objectsMap.values()).filter((o) => o.visible && o.userData.kind !== 'stroke');
        const hits = raycaster.intersectObjects(targets, true);
        if (hits.length) {
          const n = hits[0].face ? hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld).normalize() : new THREE.Vector3(0, 1, 0);
          return { pt: hits[0].point.clone().addScaledVector(n, 0.015), normal: n };
        }
      }
      const pl = new THREE.Plane();
      if (eng.planeModeRef === 'xz') pl.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0));
      else if (eng.planeModeRef === 'xy') pl.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0));
      else if (eng.planeModeRef === 'yz') pl.setFromNormalAndCoplanarPoint(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0));
      else {
        const dir = new THREE.Vector3();
        eng.activeCam.getWorldDirection(dir);
        pl.setFromNormalAndCoplanarPoint(dir.negate(), eng.controls.target);
      }
      const out = new THREE.Vector3();
      raycaster.ray.intersectPlane(pl, out);
      return { pt: out, normal: pl.normal.clone() };
    };

    const applySculptStep = (cx, cy, pressure = 0.85) => {
      const selected = eng.selectedIdRef ? eng.objectsMap.get(eng.selectedIdRef) : null;
      if (!selected) return;
      setRay(cx, cy);
      const hits = raycaster.intersectObject(selected, true);
      const hit = hits.find((item) => item.object.isMesh);
      if (!hit) return;
      const target = hit.object;
      const worldPt = hit.point.clone();
      const worldN = hit.face ? hit.face.normal.clone().transformDirection(target.matrixWorld).normalize() : new THREE.Vector3(0, 1, 0);

      const mode = eng.sculptModeRef;
      const opts = eng.sculptOptsRef;
      const pressure01 = clamp(pressure > 0 ? pressure : 0.85, 0.15, 1);
      const radius = opts.radius * (opts.pressureSize ? (0.55 + pressure01 * 0.45) : 1);
      const strength = opts.strength * (opts.pressureStrength ? (0.35 + pressure01 * 0.65) : 1);
      const falloff = opts.falloff;

      // Real triangle erasing
      if (mode === 'erase') {
        const invM = new THREE.Matrix4().copy(target.matrixWorld).invert();
        const localPt = worldPt.clone().applyMatrix4(invM);
        const geo = target.geometry;
        const pos = geo.attributes.position;
        const tc = getTriCount(geo);
        const del = [];
        const worldScale = new THREE.Vector3();
        target.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), worldScale);
        const localRadius = radius / Math.max(worldScale.x, worldScale.y, worldScale.z, 0.001);
        for (let fi = 0; fi < tc; fi++) {
          const i0 = geo.index ? geo.index.getX(fi * 3) : fi * 3;
          const i1 = geo.index ? geo.index.getX(fi * 3 + 1) : i0 + 1;
          const i2 = geo.index ? geo.index.getX(fi * 3 + 2) : i0 + 2;
          const cxTri = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
          const cyTri = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
          const czTri = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
          if (localPt.distanceTo(new THREE.Vector3(cxTri, cyTri, czTri)) < localRadius) del.push(fi);
        }
        if (del.length) {
          const next = safeDeleteTriangles(geo, del);
          const beforeGeometry = eng.sculptGeometryStartMap.get(target);
          if (geo !== beforeGeometry) geo.dispose();
          target.geometry = next;
        }
        return;
      }

      // Vertex Paint
      if (mode === 'paint') {
        const invM = new THREE.Matrix4().copy(target.matrixWorld).invert();
        const localPt = worldPt.clone().applyMatrix4(invM);
        const geo = target.geometry;
        const pos = geo.attributes.position;
        if (!geo.attributes.color) {
          geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.count * 3).fill(1), 3));
          target.material.vertexColors = true;
          target.material.needsUpdate = true;
        }
        const colAttr = geo.attributes.color;
        const c = new THREE.Color(eng.colorRef);
        for (let i = 0; i < pos.count; i++) {
          const d = localPt.distanceTo(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
          if (d < radius) {
            const w = evalFalloff(d, radius, falloff) * clamp(strength * 5, 0.1, 1);
            colAttr.setXYZ(i, colAttr.getX(i) * (1 - w) + c.r * w, colAttr.getY(i) * (1 - w) + c.g * w, colAttr.getZ(i) * (1 - w) + c.b * w);
          }
        }
        colAttr.needsUpdate = true;
        return;
      }

      // Welded spatial displacement sculpting
      const geo = target.geometry;
      const pos = geo.attributes.position;
      const invM = new THREE.Matrix4().copy(target.matrixWorld).invert();
      const worldScale = new THREE.Vector3();
      target.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), worldScale);
      const localRadius = radius / Math.max(worldScale.x, worldScale.y, worldScale.z, 0.001);
      const safeStrength = clamp(strength, 0.005, 0.18);
      const applyCenter = (wCenter, wNorm, isMirrored) => {
        const lCenter = wCenter.clone().applyMatrix4(invM);
        const lNorm = wNorm.clone().transformDirection(invM).normalize();
        const hash = eng.sculptHash || buildWeldedVertexHash(geo);
        const dirSign = (mode === 'carve' || mode === 'crease') ? -1 : 1;
        void isMirrored;

        if (mode === 'smooth') {
          applyLocalLaplacian(geo, lCenter, localRadius, clamp(safeStrength * 3.5, 0.08, 0.42), falloff);
          return;
        }
        const grabDelta = mode === 'grab' && eng.sculptLastWorldPt
          ? worldPt.clone().sub(eng.sculptLastWorldPt).applyMatrix4(invM)
          : null;
        hash.forEach((indices) => {
          const idx0 = indices[0];
          const v = new THREE.Vector3(pos.getX(idx0), pos.getY(idx0), pos.getZ(idx0));
          const d = v.distanceTo(lCenter);
          if (d >= localRadius) return;
          const w = evalFalloff(d, localRadius, falloff);
          if (mode === 'flatten') {
            const distPlane = v.clone().sub(lCenter).dot(lNorm);
            v.addScaledVector(lNorm, -distPlane * w * 0.4);
          } else if (mode === 'grab' && grabDelta) {
            v.addScaledVector(grabDelta, w * clamp(safeStrength * 4, 0.2, 1));
          } else if (mode === 'inflate') {
            v.addScaledVector(lNorm, safeStrength * w);
          } else if (mode === 'crease') {
            v.addScaledVector(lNorm, -safeStrength * w * 1.25);
          } else {
            v.addScaledVector(lNorm, dirSign * safeStrength * w);
          }
          for (const idx of indices) pos.setXYZ(idx, v.x, v.y, v.z);
        });
      };

      applyCenter(worldPt, worldN, false);
      if (eng.mirrorRef.x) {
        const mPt = worldPt.clone(); mPt.x = 2 * (eng.mirrorRef.offset || 0) - mPt.x;
        const mN = worldN.clone(); mN.x = -mN.x;
        applyCenter(mPt, mN, true);
      }
      pos.needsUpdate = true;
      smoothWeldedNormals(geo);
      eng.sculptLastWorldPt = worldPt.clone();
    };

    const rebuildPreview = () => {
      while (eng.previewGroup.children.length) {
        const c = eng.previewGroup.children[0];
        c.geometry?.dispose(); c.material?.dispose();
        eng.previewGroup.remove(c);
      }
      if (eng.toolRef === 'sketch') {
        if (eng.currentPts.length < 2) return;
        const pts = eng.currentPts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: eng.colorRef, transparent: true, opacity: 0.95, depthTest: false }),
        );
        line.renderOrder = 1000;
        eng.previewGroup.add(line);
        return;
      }
      if (eng.toolRef === 'shape') {
        if (eng.currentShapePts.length < 2) return;
        if (eng.currentShapePts.length >= 3) {
          const geo = buildExtrudedShapeGeometry(eng.currentShapePts, {
            depth: eng.drawOptsRef.shapeDepth,
            bevel: eng.drawOptsRef.shapeBevel,
          });
          if (geo) {
            const mat = new THREE.MeshStandardMaterial({
              color: eng.colorRef,
              roughness: eng.roughRef,
              metalness: eng.metalRef,
              transparent: true,
              opacity: 0.72,
              side: THREE.DoubleSide,
            });
            eng.previewGroup.add(new THREE.Mesh(geo, mat));
          }
        }
        const pts = eng.currentShapePts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
        if (pts.length >= 2) {
          pts.push(pts[0]);
          const outline = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({ color: eng.colorRef, transparent: true, opacity: 0.9, depthTest: false }),
          );
          outline.renderOrder = 1000;
          eng.previewGroup.add(outline);
        }
        return;
      }
      if (eng.currentPts.length < 2) return;
      const mat = new THREE.MeshStandardMaterial({ color: eng.colorRef, roughness: eng.roughRef, metalness: eng.metalRef, side: THREE.DoubleSide });
      eng.previewGroup.add(new THREE.Mesh(buildStrokeGeometry(eng.currentPts, eng.drawOptsRef), mat));
      if (eng.mirrorRef.x) {
        const off = eng.mirrorRef.offset || 0;
        const mPts = eng.currentPts.map((pt) => ({ ...pt, x: 2 * off - pt.x }));
        eng.previewGroup.add(new THREE.Mesh(buildStrokeGeometry(mPts, eng.drawOptsRef), mat));
      }
    };

    const onPointerDown = (e) => {
      if (eng.settingsRef.stylusOnly && e.pointerType !== 'pen' && e.pointerType !== 'mouse') return;
      eng.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (eng.activePointers.size > 1) {
        eng.isDrawing = false; eng.isSculpting = false;
        const pointers = Array.from(eng.activePointers.values());
        const distance = pointers.length >= 2
          ? Math.hypot(pointers[0].x - pointers[1].x, pointers[0].y - pointers[1].y)
          : 0;
        eng.twoFingerTap = { distance, moved: false, time: performance.now() };
        controls.enabled = true;
        return;
      }
      if (e.button !== 0 || e.altKey) return;

      const tMode = eng.toolRef;
      if (tMode === 'sketch') {
        const activeLayer = eng.layersRef.find((layer) => layer.id === eng.activeLayerIdRef);
        if (activeLayer?.locked) { toast(isRTL ? 'الطبقة مقفلة' : 'Layer is locked', 'warning'); return; }
      }
      if (tMode === 'sculpt' || tMode === 'draw' || tMode === 'shape') {
        const selected = eng.selectedIdRef ? eng.objectsMap.get(eng.selectedIdRef) : null;
        const selectedLayer = selected?.userData?.layerId
          ? eng.layersRef.find((layer) => layer.id === selected.userData.layerId)
          : null;
        if (selectedLayer?.locked) { toast(isRTL ? 'الطبقة مقفلة' : 'Layer is locked', 'warning'); return; }
      }
      if (tMode === 'sketch') {
        controls.enabled = false;
        const hit = getDrawHit(e.clientX, e.clientY);
        eng.isDrawing = true;
        eng.stabPos = hit.pt.clone();
        eng.currentPts = [{ x: hit.pt.x, y: hit.pt.y, z: hit.pt.z, p: e.pressure > 0 ? e.pressure : 0.85, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z }];
        setHasInteracted(true);
      } else if (tMode === 'draw') {
        controls.enabled = false;
        const hit = getDrawHit(e.clientX, e.clientY);
        eng.isDrawing = true;
        eng.stabPos = hit.pt.clone();
        eng.currentPts = [{ x: hit.pt.x, y: hit.pt.y, z: hit.pt.z, p: e.pressure > 0 ? e.pressure : 0.85, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z }];
        setHasInteracted(true);
      } else if (tMode === 'shape') {
        controls.enabled = false;
        const hit = getDrawHit(e.clientX, e.clientY);
        eng.isDrawing = true;
        eng.currentShapePts = [{ x: hit.pt.x, y: hit.pt.y, z: hit.pt.z, p: e.pressure > 0 ? e.pressure : 0.85, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z }];
        setHasInteracted(true);
      } else if (tMode === 'sculpt') {
        const selected = eng.selectedIdRef ? eng.objectsMap.get(eng.selectedIdRef) : null;
        let target = null;
        if (selected?.isMesh) target = selected;
        else if (selected) selected.traverse((child) => { if (!target && child.isMesh) target = child; });
        if (!target) { toast(t.selectMeshFirst, 'warning'); return; }
        if (eng.modifierBaseGeometries.has(target.uuid)) {
          toast(isRTL ? 'طبّق المعدّلات قبل النحت على الشبكة.' : 'Apply the modifier stack before sculpting this mesh.', 'warning');
          return;
        }
        if (target.isSkinnedMesh) {
          toast(isRTL ? t.restPoseWarn : 'Rigged mesh detected. Reset the pose before topology or sculpt edits.', 'warning');
          handleResetPose();
        }
        controls.enabled = false;
        eng.isSculpting = true;
        eng.sculptHash = buildWeldedVertexHash(target.geometry);
        eng.sculptStartPos = new Float32Array(target.geometry.attributes.position.array);
        eng.sculptStartMap = new Map();
        selected?.traverse((child) => {
          if (child.isMesh && child.geometry?.attributes?.position) {
            eng.sculptStartMap.set(child, new Float32Array(child.geometry.attributes.position.array));
          }
        });
        eng.sculptGeometryStartMap = eng.sculptModeRef === 'erase'
          ? new Map(Array.from(eng.sculptStartMap.keys(), (child) => [child, child.geometry]))
          : new Map();
        eng.sculptLastWorldPt = null;
        applySculptStep(e.clientX, e.clientY, e.pressure);
      } else if (tMode === 'select' || tMode === 'pose') {
        setRay(e.clientX, e.clientY);
        const boneHits = raycaster.intersectObjects(Array.from(eng.boneGizmos.values()), false);
        if (boneHits.length) {
          setSelectedBoneId(boneHits[0].object.userData.boneId);
          setRightTab('bones');
          return;
        }
        const hits = raycaster.intersectObjects(Array.from(eng.objectsMap.values()).filter((o) => o.visible), true);
        if (hits.length) {
          let cur = hits[0].object;
          while (cur.parent && !eng.objectsMap.has(cur.userData?.id)) cur = cur.parent;
          if (cur.userData?.id) { setSelectedId(cur.userData.id); setSelectedBoneId(null); }
        } else {
          setSelectedId(null);
        }
      } else if (tMode === 'bone') {
        const hit = getDrawHit(e.clientX, e.clientY);
        const bid = uid('bone');
        const nb = new THREE.Bone();
        nb.name = `Bone_${eng.bonesMap.size + 1}`;
        const parent = eng.selectedBoneIdRef ? eng.bonesMap.get(eng.selectedBoneIdRef) : null;
        if (parent) {
          const pw = new THREE.Vector3(); parent.getWorldPosition(pw);
          nb.position.copy(hit.pt.clone().sub(pw));
          parent.add(nb);
        } else {
          nb.position.copy(hit.pt);
          eng.bonesGroup.add(nb);
          eng.rootBones.push(nb);
        }
        registerBoneVisual(nb, bid);
        rebuildSkeletonHelper();
        setSelectedBoneId(bid);
        refreshBonesMeta();
        setSaveStatus('unsaved');
        setHasInteracted(true);
      } else if (tMode === 'eyedropper') {
        setRay(e.clientX, e.clientY);
        const hits = raycaster.intersectObjects(Array.from(eng.objectsMap.values()).filter((o) => o.visible), true);
        if (hits.length && hits[0].object.material?.color) {
          const hex = '#' + hits[0].object.material.color.getHexString();
          setActiveColor(hex); pushColorHistory(hex); setTool('draw');
        }
      } else if (tMode === 'erase') {
        setRay(e.clientX, e.clientY);
        const hits = raycaster.intersectObjects(Array.from(eng.objectsMap.values()).filter((o) => o.visible), true);
        if (hits.length) {
          let cur = hits[0].object;
          while (cur.parent && !eng.objectsMap.has(cur.userData?.id)) cur = cur.parent;
          const id = cur.userData?.id;
          if (id) {
            const obj = eng.objectsMap.get(id);
            eng.scene.remove(obj); eng.objectsMap.delete(id);
            if (eng.selectedIdRef === id) setSelectedId(null);
            refreshSceneMeta();
            pushHistory({
              undo: () => { eng.scene.add(obj); eng.objectsMap.set(id, obj); },
              redo: () => { eng.scene.remove(obj); eng.objectsMap.delete(id); },
            });
          }
        }
      }
    };

    const onPointerMove = (e) => {
      if (eng.activePointers.has(e.pointerId)) {
        eng.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (eng.activePointers.size >= 2 && eng.twoFingerTap) {
        const pointers = Array.from(eng.activePointers.values());
        const distance = Math.hypot(pointers[0].x - pointers[1].x, pointers[0].y - pointers[1].y);
        if (Math.abs(distance - eng.twoFingerTap.distance) > 28) eng.twoFingerTap.moved = true;
      }
      // Surface brush ring feedback
      const tMode = eng.toolRef;
      if (tMode === 'sculpt') {
        const selected = eng.selectedIdRef ? eng.objectsMap.get(eng.selectedIdRef) : null;
        if (selected) {
          setRay(e.clientX, e.clientY);
          const hits = raycaster.intersectObject(selected, true);
          const hit = hits.find((item) => item.object.isMesh);
          if (hit) {
            const target = hit.object;
            const p = hit.point;
            const n = hit.face ? hit.face.normal.clone().transformDirection(target.matrixWorld).normalize() : new THREE.Vector3(0, 1, 0);
            const pressure01 = clamp(e.pressure > 0 ? e.pressure : 0.85, 0.15, 1);
            const r = eng.sculptOptsRef.radius * (eng.sculptOptsRef.pressureSize ? (0.55 + pressure01 * 0.45) : 1);
            eng.brushRing.visible = true;
            eng.brushRing.position.copy(p).addScaledVector(n, 0.01);
            eng.brushRing.lookAt(p.clone().add(n));
            eng.brushRing.scale.set(r, r, r);
            eng.brushRing.material.color.set(eng.sculptModeRef === 'carve' || eng.sculptModeRef === 'erase' ? 0xe11d48 : eng.sculptModeRef === 'smooth' ? 0x10b981 : 0x22d3ee);
            if (eng.mirrorRef.x) {
              eng.mirrorRing.visible = true;
              const mp = p.clone(); mp.x = 2 * (eng.mirrorRef.offset || 0) - mp.x;
              const mn = n.clone(); mn.x = -mn.x;
              eng.mirrorRing.position.copy(mp).addScaledVector(mn, 0.01);
              eng.mirrorRing.lookAt(mp.clone().add(mn));
              eng.mirrorRing.scale.set(r, r, r);
            } else eng.mirrorRing.visible = false;
          } else { eng.brushRing.visible = false; eng.mirrorRing.visible = false; }
        }
      } else { eng.brushRing.visible = false; eng.mirrorRing.visible = false; }

      if (eng.isSculpting) {
        const now = performance.now();
        if (now - eng.lastSculptAt < 16) return;
        eng.lastSculptAt = now;
        applySculptStep(e.clientX, e.clientY, e.pressure);
        return;
      }
      if (!eng.isDrawing) return;
      if (tMode === 'sketch') {
        const hit = getDrawHit(e.clientX, e.clientY);
        const stab = clamp(eng.drawOptsRef.stabilization || 0.35, 0, 0.9);
        eng.stabPos.lerp(hit.pt, 1 - stab * 0.78);
        const last = eng.currentPts[eng.currentPts.length - 1];
        if (eng.stabPos.distanceTo(new THREE.Vector3(last.x, last.y, last.z)) > 0.018) {
          eng.currentPts.push({ x: eng.stabPos.x, y: eng.stabPos.y, z: eng.stabPos.z, p: e.pressure > 0 ? e.pressure : 0.85, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z });
          rebuildPreview();
        }
        return;
      }
      if (tMode === 'shape') {
        const hit = getDrawHit(e.clientX, e.clientY);
        const last = eng.currentShapePts[eng.currentShapePts.length - 1];
        if (!last || hit.pt.distanceTo(new THREE.Vector3(last.x, last.y, last.z)) > 0.055) {
          eng.currentShapePts.push({ x: hit.pt.x, y: hit.pt.y, z: hit.pt.z, p: e.pressure > 0 ? e.pressure : 0.85, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z });
          rebuildPreview();
        }
        return;
      }
      if (tMode !== 'draw') return;
      const hit = getDrawHit(e.clientX, e.clientY);
      const stab = clamp(eng.drawOptsRef.stabilization || 0.35, 0, 0.9);
      eng.stabPos.lerp(hit.pt, 1 - stab * 0.78);
      const last = eng.currentPts[eng.currentPts.length - 1];
      if (eng.stabPos.distanceTo(new THREE.Vector3(last.x, last.y, last.z)) > 0.03) {
        eng.currentPts.push({ x: eng.stabPos.x, y: eng.stabPos.y, z: eng.stabPos.z, p: e.pressure > 0 ? e.pressure : 0.85, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z });
        rebuildPreview();
      }
    };

    const onPointerUp = (e) => {
      const wasTwoFingerTap = eng.activePointers.size >= 2
        && eng.twoFingerTap
        && !eng.twoFingerTap.moved
        && performance.now() - eng.twoFingerTap.time < 900;
      eng.activePointers.delete(e.pointerId);
      if (wasTwoFingerTap && eng.activePointers.size === 0) {
        eng.twoFingerTap = null;
        handleUndo();
        controls.enabled = true;
        return;
      }
      if (eng.activePointers.size === 0) controls.enabled = true;

      if (eng.isSculpting) {
        eng.isSculpting = false;
        if (eng.sculptModeRef === 'erase' && eng.sculptGeometryStartMap.size) {
          const beforeMap = eng.sculptGeometryStartMap;
          const afterMap = new Map();
          beforeMap.forEach((before, mesh) => {
            if (mesh.geometry !== before) afterMap.set(mesh, mesh.geometry);
          });
          if (afterMap.size) {
            pushHistory({
              undo: () => beforeMap.forEach((geometry, mesh) => { mesh.geometry = geometry; }),
              redo: () => afterMap.forEach((geometry, mesh) => { mesh.geometry = geometry; }),
              dispose: () => {
                const liveGeometries = new Set();
                eng.objectsMap.forEach((root) => root.traverse((child) => {
                  if (child.isMesh && child.geometry) liveGeometries.add(child.geometry);
                }));
                new Set([...beforeMap.values(), ...afterMap.values()]).forEach((geometry) => {
                  if (!liveGeometries.has(geometry)) geometry.dispose();
                });
              },
            });
          }
          eng.sculptGeometryStartMap = new Map();
          eng.sculptStartMap = new Map();
          eng.sculptHash = null;
          eng.sculptStartPos = null;
          eng.sculptLastWorldPt = null;
          refreshSceneMeta();
          return;
        }
        if (eng.sculptStartMap?.size) {
          const afterMap = new Map();
          eng.sculptStartMap.forEach((prev, mesh) => {
            afterMap.set(mesh, new Float32Array(mesh.geometry.attributes.position.array));
          });
          pushHistory({
            undo: () => eng.sculptStartMap.forEach((prev, mesh) => {
              if (mesh.geometry.attributes.position.array.length === prev.length) {
                mesh.geometry.attributes.position.array.set(prev);
                mesh.geometry.attributes.position.needsUpdate = true;
                mesh.geometry.computeVertexNormals();
              }
            }),
            redo: () => afterMap.forEach((after, mesh) => {
              if (mesh.geometry.attributes.position.array.length === after.length) {
                mesh.geometry.attributes.position.array.set(after);
                mesh.geometry.attributes.position.needsUpdate = true;
                mesh.geometry.computeVertexNormals();
              }
            }),
          });
        }
        eng.sculptHash = null; eng.sculptStartPos = null; eng.sculptStartMap = new Map();
        eng.sculptGeometryStartMap = new Map();
        eng.sculptLastWorldPt = null;
        return;
      }

      if (!eng.isDrawing) return;
      eng.isDrawing = false;
      if (eng.toolRef === 'sketch') {
        const pts = [...eng.currentPts];
        eng.currentPts = [];
        rebuildPreview();
        if (pts.length >= 2) {
          const id = uid('sketch');
          const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y, p.z)));
          const mat = new THREE.LineBasicMaterial({ color: eng.colorRef, transparent: eng.opacRef < 1, opacity: eng.opacRef, depthTest: false });
          const line = new THREE.Line(geo, mat);
          line.renderOrder = 50;
          line.userData = { id, name: `${isRTL ? 'سكتش' : 'Sketch'} ${eng.objectsMap.size + 1}`, kind: 'sketch', layerId: activeLayerId };
          eng.scene.add(line);
          eng.objectsMap.set(id, line);
          refreshSceneMeta();
          pushHistory({
            undo: () => { eng.scene.remove(line); eng.objectsMap.delete(id); },
            redo: () => { eng.scene.add(line); eng.objectsMap.set(id, line); },
          });
        }
        return;
      }
      if (eng.toolRef === 'shape') {
        const pts = [...eng.currentShapePts];
        eng.currentShapePts = [];
        rebuildPreview();
        if (pts.length >= 3) {
          const geo = buildExtrudedShapeGeometry(pts, {
            depth: eng.drawOptsRef.shapeDepth,
            bevel: eng.drawOptsRef.shapeBevel,
          });
          if (geo) {
            const id = uid('shape');
            const mat = new THREE.MeshStandardMaterial({
              color: eng.colorRef,
              roughness: eng.roughRef,
              metalness: eng.metalRef,
              emissive: eng.emisRef > 0 ? eng.colorRef : '#000000',
              emissiveIntensity: eng.emisRef,
              transparent: eng.opacRef < 1,
              opacity: eng.opacRef,
              side: THREE.DoubleSide,
            });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.userData = { id, name: `${isRTL ? 'قالب مملوء' : 'Filled Shape'} ${eng.objectsMap.size + 1}`, kind: 'shape', layerId: activeLayerId };
            eng.scene.add(mesh);
            eng.objectsMap.set(id, mesh);
            refreshSceneMeta();
            pushHistory({
              undo: () => { eng.scene.remove(mesh); eng.objectsMap.delete(id); },
              redo: () => { eng.scene.add(mesh); eng.objectsMap.set(id, mesh); },
            });
          }
        }
        return;
      }
      if (eng.currentPts.length >= 2) {
        const pts = [...eng.currentPts];
        eng.currentPts = [];
        rebuildPreview();
        const created = [];
        const addStroke = (sPts) => {
          const id = uid('str');
          const geo = buildStrokeGeometry(sPts, eng.drawOptsRef);
          const mat = new THREE.MeshStandardMaterial({
            color: eng.colorRef, roughness: eng.roughRef, metalness: eng.metalRef,
            emissive: eng.emisRef > 0 ? eng.colorRef : '#000000', emissiveIntensity: eng.emisRef,
            transparent: eng.opacRef < 1, opacity: eng.opacRef, side: THREE.DoubleSide,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow = true; mesh.receiveShadow = true;
          mesh.userData = { id, name: `${isRTL ? 'خط' : 'Stroke'} ${eng.objectsMap.size + 1}`, kind: 'stroke', layerId: activeLayerId };
          eng.scene.add(mesh);
          eng.objectsMap.set(id, mesh);
          created.push({ id, mesh });
        };
        addStroke(pts);
        if (eng.mirrorRef.x) {
          const off = eng.mirrorRef.offset || 0;
          addStroke(pts.map((pt) => ({ ...pt, x: 2 * off - pt.x })));
        }
        refreshSceneMeta();
        pushHistory({
          undo: () => { created.forEach(({ id, mesh }) => { eng.scene.remove(mesh); eng.objectsMap.delete(id); }); },
          redo: () => { created.forEach(({ id, mesh }) => { eng.scene.add(mesh); eng.objectsMap.set(id, mesh); }); },
        });
      }
    };

    const el = renderer.domElement;
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    let rafId = 0, frames = 0, lastT = performance.now(), prevNow = performance.now();
    const animate = (now) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.1, (now - prevNow) / 1000);
      prevNow = now;

      // Live Keyframe Playback
      if (eng.isPlayingRef && eng.keyframesRef.length >= 2) {
        eng.playTime = (eng.playTime + dt) % Math.max(0.2, eng.animDurationRef);
        const kfs = eng.keyframesRef;
        const idxF = (eng.playTime / eng.animDurationRef) * (kfs.length - 1);
        const i0 = Math.floor(idxF), i1 = Math.min(kfs.length - 1, i0 + 1), f = idxF - i0;
        const k0 = kfs[i0].rots, k1 = kfs[i1].rots;
        eng.bonesMap.forEach((bone, bid) => {
          if (k0[bid] && k1[bid]) {
            const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(...k0[bid]));
            const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(...k1[bid]));
            bone.quaternion.slerpQuaternions(q0, q1, f);
          }
        });
      }

      controls.update();
      renderer.render(scene, eng.activeCam);
      frames++;
      const elapsed = now - lastT;
      if (elapsed > 700) {
        const fps = Math.round((frames * 1000) / elapsed);
        setTelemetry((p) => ({ ...p, fps: Number.isFinite(fps) ? fps : 0, calls: renderer.info.render.calls }));
        if (!eng.settingsRef?.legacyMode && Number.isFinite(fps) && fps > 0) {
          const targetRatio = fps < 38
            ? 1
            : fps < 50
              ? 1.25
              : Math.min(window.devicePixelRatio || 1, 2);
          const currentRatio = renderer.getPixelRatio();
          if (Math.abs(currentRatio - targetRatio) > 0.15) {
            renderer.setPixelRatio(targetRatio);
            const nw = mountRef.current?.clientWidth || window.innerWidth;
            const nh = mountRef.current?.clientHeight || window.innerHeight;
            renderer.setSize(nw, nh, false);
          }
        }
        frames = 0; lastT = now;
      }
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      el.removeEventListener('webglcontextlost', onLost);
      el.removeEventListener('webglcontextrestored', onRestored);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerUp);
      controls.dispose();
      if (eng.envRT) eng.envRT.dispose();
      renderer.dispose();
      if (container.contains(el)) container.removeChild(el);
    };
  }, []);

  // Sync grid/axes/mirror plane/camera
  useEffect(() => {
    const eng = engineRef.current;
    if (eng.grid) eng.grid.visible = settings.showGrid;
    if (eng.axes) eng.axes.visible = settings.showAxes;
    if (eng.keyLight) eng.keyLight.castShadow = settings.shadows;
    if (eng.renderer) eng.renderer.setPixelRatio(settings.legacyMode ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    if (eng.scene && eng.grid) {
      const desired = clamp(settings.gridDensity || 32, 16, 100);
      if (eng.grid.geometry.parameters?.divisions !== desired) {
        eng.scene.remove(eng.grid);
        eng.grid.geometry.dispose();
        eng.grid.material.dispose();
        const nextGrid = new THREE.GridHelper(16, desired, 0x2c3648, 0x1a202c);
        nextGrid.visible = settings.showGrid;
        eng.scene.add(nextGrid);
        eng.grid = nextGrid;
      }
    }
  }, [settings]);

  useEffect(() => {
    const eng = engineRef.current;
    eng.bonesMap.forEach((bone, id) => {
      const marker = eng.boneGizmos.get(id);
      if (marker) marker.visible = settings.showBones;
    });
    if (eng.skeletonHelper) eng.skeletonHelper.visible = settings.showBones;
  }, [settings.showBones]);

  useEffect(() => {
    const eng = engineRef.current;
    const mesh = selectedId ? eng.objectsMap.get(selectedId) : null;
    if (!mesh) return;
    mesh.traverse((child) => {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((mat) => {
        if (!mat) return;
        mat.color?.set(activeColor);
        if ('metalness' in mat) mat.metalness = metalness;
        if ('roughness' in mat) mat.roughness = roughness;
        if ('emissiveIntensity' in mat) mat.emissiveIntensity = emissiveInt;
        if ('opacity' in mat) {
          mat.opacity = opacity;
          mat.transparent = opacity < 1;
        }
        mat.needsUpdate = true;
      });
    });
  }, [activeColor, metalness, roughness, emissiveInt, opacity]);

  useEffect(() => {
    const eng = engineRef.current;
    if (eng.mirrorPlane) {
      eng.mirrorPlane.visible = mirror.showPlane && (mirror.x || mirror.y || mirror.z);
      eng.mirrorPlane.position.x = mirror.offset || 0;
    }
  }, [mirror]);

  useEffect(() => {
    const eng = engineRef.current;
    eng.objectsMap.forEach((object) => {
      const layerId = object.userData?.layerId;
      if (layerId) {
        const rootLayer = layers.find((item) => item.id === layerId);
        if (rootLayer) object.visible = rootLayer.visible;
      }
      object.traverse((child) => {
        if (child === object) return;
        const childLayerId = child.userData?.layerId;
        if (!childLayerId) return;
        const childLayer = layers.find((item) => item.id === childLayerId);
        if (childLayer) child.visible = childLayer.visible;
      });
    });
    refreshSceneMeta();
  }, [layers, refreshSceneMeta]);

  useEffect(() => {
    const eng = engineRef.current;
    if (!eng.perspCam || !eng.orthoCam || !eng.controls) return;
    const next = isOrtho ? eng.orthoCam : eng.perspCam;
    if (eng.activeCam !== next) {
      next.position.copy(eng.activeCam.position);
      next.quaternion.copy(eng.activeCam.quaternion);
      eng.activeCam = next; eng.controls.object = next; eng.controls.update();
    }
  }, [isOrtho]);

  // ============================================================================
  // 10. ACTIONS: PRIMITIVES, AUTO-RIG, SUBDIVIDE, IMPORT, EXPORT
  // ============================================================================

  const handleAddPrimitive = (type) => {
    const eng = engineRef.current;
    const id = uid('prim');
    let geo;
    switch (type) {
      case 'sphere': geo = new THREE.SphereGeometry(0.95, 24, 18); break;
      case 'cube': geo = new THREE.BoxGeometry(1.4, 1.4, 1.4, 4, 4, 4); break;
      case 'cylinder': geo = new THREE.CylinderGeometry(0.7, 0.7, 1.8, 20, 4); break;
      case 'capsule': geo = new THREE.CapsuleGeometry(0.55, 1.3, 8, 20); break;
      case 'cone': geo = new THREE.ConeGeometry(0.85, 1.8, 20, 3); break;
      case 'torus': geo = new THREE.TorusGeometry(0.95, 0.28, 12, 24); break;
      case 'plane': geo = new THREE.PlaneGeometry(2.2, 2.2, 8, 8); break;
      case 'circle': geo = new THREE.CircleGeometry(1.0, 24); break;
      case 'icosahedron': geo = new THREE.IcosahedronGeometry(0.95, 2); break;
      default: geo = new THREE.BoxGeometry(1.4, 1.4, 1.4);
    }
    geo.computeVertexNormals();
    smoothWeldedNormals(geo);
    const mat = new THREE.MeshStandardMaterial({ color: activeColor, roughness, metalness, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(0, 1.0, 0);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData = { id, name: t.shapes[type] || type, kind: 'primitive', layerId: activeLayerId };
    eng.scene.add(mesh);
    eng.objectsMap.set(id, mesh);
    setSelectedId(id); setHasInteracted(true); setShowShapeMenu(false);
    refreshSceneMeta();
  };

  const rebuildModifierStack = (mesh, modifiers) => {
    const eng = engineRef.current;
    const existingBase = eng.modifierBaseGeometries.get(mesh.uuid);
    const base = existingBase || new THREE.BufferGeometry().copy(mesh.geometry);
    try {
      const evaluated = evaluateModifierStack(base, modifiers);
      if (!existingBase) eng.modifierBaseGeometries.set(mesh.uuid, base);
      const previous = mesh.geometry;
      mesh.geometry = evaluated;
      if (previous !== base) previous.dispose();
      mesh.userData.modifiers = modifiers;
      setModifierRevision((revision) => revision + 1);
      refreshSceneMeta();
      refreshOverlays();
    } catch (error) {
      if (!existingBase) base.dispose();
      toast(error.message, 'error');
    }
  };

  const handleAddModifier = () => {
    const mesh = selectedModifierMesh;
    if (!mesh) { toast(t.selectMeshFirst, 'warning'); return; }
    const defaults = {
      subdivision: { levels: 1 },
      mirror: { axis: 'x', offset: 0 },
      smooth: { factor: 0.2 },
      decimate: { keepRatio: 0.7 },
    };
    const modifier = { id: uid('modifier'), type: modifierType, enabled: true, ...defaults[modifierType] };
    rebuildModifierStack(mesh, [...(mesh.userData.modifiers || []), modifier]);
  };

  const handleUpdateModifier = (id, changes) => {
    const mesh = selectedModifierMesh;
    if (!mesh) return;
    const stack = (mesh.userData.modifiers || []).map((modifier) => (
      modifier.id === id ? { ...modifier, ...changes } : modifier
    ));
    rebuildModifierStack(mesh, stack);
  };

  const handleRemoveModifier = (id) => {
    const mesh = selectedModifierMesh;
    if (!mesh) return;
    const stack = (mesh.userData.modifiers || []).filter((modifier) => modifier.id !== id);
    const base = engineRef.current.modifierBaseGeometries.get(mesh.uuid);
    if (!stack.length && base) {
      const evaluated = mesh.geometry;
      mesh.geometry = base;
      engineRef.current.modifierBaseGeometries.delete(mesh.uuid);
      if (evaluated !== base) evaluated.dispose();
      delete mesh.userData.modifiers;
      setModifierRevision((revision) => revision + 1);
      refreshSceneMeta();
      refreshOverlays();
      return;
    }
    rebuildModifierStack(mesh, stack);
  };

  const handleMoveModifier = (id, direction) => {
    const mesh = selectedModifierMesh;
    if (!mesh) return;
    const stack = [...(mesh.userData.modifiers || [])];
    const index = stack.findIndex((modifier) => modifier.id === id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= stack.length) return;
    [stack[index], stack[nextIndex]] = [stack[nextIndex], stack[index]];
    rebuildModifierStack(mesh, stack);
  };

  const handleApplyModifiers = () => {
    const mesh = selectedModifierMesh;
    if (!mesh || !mesh.userData.modifiers?.length) return;
    const base = engineRef.current.modifierBaseGeometries.get(mesh.uuid);
    base?.dispose();
    engineRef.current.modifierBaseGeometries.delete(mesh.uuid);
    delete mesh.userData.modifiers;
    setModifierRevision((revision) => revision + 1);
    refreshSceneMeta();
    refreshOverlays();
  };

  const handleSubdivideSelected = (deep = false) => {
    const eng = engineRef.current;
    const root = selectedId ? eng.objectsMap.get(selectedId) : null;
    let mesh = root?.isMesh ? root : null;
    if (!mesh && root) root.traverse((child) => { if (!mesh && child.isMesh) mesh = child; });
    if (!mesh?.isMesh) { toast(t.selectMeshFirst, 'warning'); return; }
    if (eng.modifierBaseGeometries.has(mesh.uuid)) {
      toast(isRTL ? 'طبّق المعدّلات قبل تعديل الشبكة مباشرة.' : 'Apply the modifier stack before editing topology.', 'warning');
      return;
    }
    let g = subdivideGeometry1x(mesh.geometry, topoOpts.smoothFactor);
    if (!g) { toast(t.triCapWarn, 'error'); return; }
    if (deep) {
      const g2 = subdivideGeometry1x(g, topoOpts.smoothFactor);
      if (g2) { g.dispose(); g = g2; } else toast(t.triCapWarn, 'warning');
    }
    mesh.geometry.dispose();
    mesh.geometry = g;
    refreshSceneMeta(); refreshOverlays();
  };

  const handleIncreaseDensityToTarget = () => {
    const eng = engineRef.current;
    const root = selectedId ? eng.objectsMap.get(selectedId) : null;
    let mesh = root?.isMesh ? root : null;
    if (!mesh && root) root.traverse((child) => { if (!mesh && child.isMesh) mesh = child; });
    if (!mesh?.isMesh) { toast(t.selectMeshFirst, 'warning'); return; }
    if (eng.modifierBaseGeometries.has(mesh.uuid)) {
      toast(isRTL ? 'طبّق المعدّلات قبل تعديل الشبكة مباشرة.' : 'Apply the modifier stack before editing topology.', 'warning');
      return;
    }
    const target = clamp(Math.round(triangleTarget), 1000, HARD_TRI_CAP);
    let g = mesh.geometry;
    let iterations = 0;
    while (getTriCount(g) < target && iterations < 8) {
      const next = subdivideGeometry1x(g, topoOpts.smoothFactor);
      if (!next) break;
      g.dispose();
      g = next;
      iterations++;
    }
    if (g !== mesh.geometry) {
      mesh.geometry = g;
      refreshSceneMeta();
      refreshOverlays();
      toast(isRTL ? `تم رفع الكثافة إلى ${getTriCount(g).toLocaleString()} مثلث تقريباً` : `Mesh density increased to ${getTriCount(g).toLocaleString()} triangles`, 'success');
    } else {
      toast(isRTL ? 'المجسم وصلت للكثافة المطلوبة أو الحد الآمن' : 'Mesh already reached the target or safety limit', 'info');
    }
  };

  const handleAutoRigAndBind = (bindImmediately = true) => {
    const eng = engineRef.current;
    const mesh = selectedId ? eng.objectsMap.get(selectedId) : null;
    if (!mesh) { toast(t.selectMeshFirst, 'warning'); return; }
    const sourceMeshes = [];
    let containsSkinnedMesh = false;
    mesh.traverse((child) => {
      if (child.isSkinnedMesh) containsSkinnedMesh = true;
      else if (child.isMesh && child.geometry?.attributes?.position) sourceMeshes.push(child);
    });
    if (containsSkinnedMesh) { toast(t.alreadyRigged, 'warning'); return; }
    if (!sourceMeshes.length) { toast(t.noRigMeshes, 'warning'); return; }

    // Clear previous bones cleanly
    eng.boneGizmos.forEach((marker) => {
      marker.parent?.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();
    });
    eng.bonesMap.clear(); eng.boneGizmos.clear(); eng.rootBones = [];
    while (eng.bonesGroup.children.length) eng.bonesGroup.remove(eng.bonesGroup.children[0]);

    const specs = generateAutoRigBones(mesh, rigTemplate);
    const byName = new Map();
    const allBones = [];
    specs.forEach((sp) => {
      const b = new THREE.Bone();
      b.name = sp.name;
      const bid = uid('bone');
      if (sp.parent && byName.has(sp.parent)) {
        const parent = byName.get(sp.parent);
        const pw = new THREE.Vector3(); parent.getWorldPosition(pw);
        b.position.set(sp.pos[0] - pw.x, sp.pos[1] - pw.y, sp.pos[2] - pw.z);
        parent.add(b);
      } else {
        b.position.set(...sp.pos);
        eng.bonesGroup.add(b);
        eng.rootBones.push(b);
      }
      byName.set(sp.name, b);
      registerBoneVisual(b, bid);
      allBones.push(b);
    });
    eng.bonesGroup.updateMatrixWorld(true);
    rebuildSkeletonHelper();
    refreshBonesMeta();

    if (bindImmediately) {
      sourceMeshes.forEach((source) => {
        source.updateWorldMatrix(true, false);
        const geo = new THREE.BufferGeometry().copy(source.geometry);
        computeCapsuleSkinWeights(geo, source.matrixWorld, allBones, weightSharpness, sideMask);
        const material = Array.isArray(source.material)
          ? source.material.map((item) => item.clone())
          : source.material.clone();
        const skinned = new THREE.SkinnedMesh(geo, material);
        skinned.name = source.name;
        skinned.userData = { ...source.userData };
        if (source.morphTargetInfluences) skinned.morphTargetInfluences = [...source.morphTargetInfluences];
        if (source.morphTargetDictionary) skinned.morphTargetDictionary = { ...source.morphTargetDictionary };
        skinned.position.copy(source.position);
        skinned.quaternion.copy(source.quaternion);
        skinned.scale.copy(source.scale);
        skinned.matrixAutoUpdate = source.matrixAutoUpdate;
        if (!source.matrixAutoUpdate) skinned.matrix.copy(source.matrix);
        skinned.visible = source.visible;
        skinned.castShadow = source.castShadow;
        skinned.receiveShadow = source.receiveShadow;
        skinned.frustumCulled = source.frustumCulled;
        skinned.renderOrder = source.renderOrder;
        skinned.layers.mask = source.layers.mask;

        const parent = source.parent || eng.scene;
        parent.add(skinned);
        while (source.children.length) skinned.add(source.children[0]);
        source.updateWorldMatrix(true, false);
        skinned.updateWorldMatrix(true, false);
        const skeleton = new THREE.Skeleton(allBones);
        skeleton.calculateInverses();
        skinned.bind(skeleton, skinned.matrixWorld.clone());
        eng.modifierBaseGeometries.get(source.uuid)?.dispose();
        eng.modifierBaseGeometries.delete(source.uuid);
        delete skinned.userData.modifiers;
        parent.remove(source);
        source.geometry.dispose();
        if (source === mesh) eng.objectsMap.set(selectedId, skinned);
      });
      refreshSceneMeta();
      toast(isRTL ? 'تم الربط التلقائي بنجاح! اختر أي عظمة وحركها.' : 'Auto-Rig bound successfully! Select any bone to pose.', 'success');
    } else {
      toast(isRTL ? 'تم توليد العظام. عدّلها ثم اضغط ربط.' : 'Bones generated. Adjust joints then click Bind.', 'info');
    }
    setSaveStatus('unsaved');
  };

  const handleSaveKeyframe = () => {
    const rots = {};
    engineRef.current.bonesMap.forEach((b, id) => { rots[id] = [b.rotation.x, b.rotation.y, b.rotation.z]; });
    setKeyframes((k) => [...k, { id: uid('kf'), rots }]);
    setSaveStatus('unsaved');
    toast(isRTL ? 'تم حفظ لقطة الحركة' : 'Keyframe saved', 'success');
  };

  const handleSaveProject = useCallback(async (notify = true) => {
    const eng = engineRef.current;
    if (!eng.scene) return;
    setSaveStatus('saving');
    try {
      const data = eng.scene.toJSON();
      const projectRoots = new Map();
      eng.objectsMap.forEach((object, id) => {
        projectRoots.set(object.uuid, {
          id,
          name: object.userData.name || id,
          kind: object.userData.kind || 'primitive',
        });
      });
      const keepProjectObjects = (objects) => {
        if (!Array.isArray(objects)) return [];
        return objects.filter((object) => {
          if (object.userData?.kind === 'rigBones') return true;
          const metadata = projectRoots.get(object.uuid);
          if (!metadata) return false;
          object.userData = { ...object.userData, ...metadata };
          return true;
        });
      };
      const removeGizmos = (object) => {
        if (!Array.isArray(object.children)) return;
        object.children = object.children.filter((child) => child.userData?.kind !== 'boneGizmo');
        object.children.forEach(removeGizmos);
      };
      data.object.children = keepProjectObjects(data.object.children);
      data.object.children.forEach(removeGizmos);
      const appendModifierBases = (objects) => {
        objects?.forEach((object) => {
          const base = eng.modifierBaseGeometries.get(object.uuid);
          if (base) {
            object.userData = {
              ...object.userData,
              modifierBaseGeometry: base.toJSON(),
            };
          }
          appendModifierBases(object.children);
        });
      };
      appendModifierBases(data.object.children);
      delete data.object.background;
      delete data.object.environment;
      await dbSave({
        id: 'current',
        name: 'AetherForm Project',
        data,
        keyframes,
        selectedId,
      });
      setSaveStatus('saved');
      if (notify) toast(isRTL ? 'تم حفظ المشروع على هذا الجهاز' : 'Project saved on this device', 'success');
    } catch (error) {
      setSaveStatus('unsaved');
      toast(error.message, 'error');
    }
  }, [isRTL, keyframes, selectedId, toast]);

  useEffect(() => {
    if (saveStatus !== 'unsaved') return undefined;
    const timeout = window.setTimeout(() => { void handleSaveProject(false); }, 1500);
    return () => window.clearTimeout(timeout);
  }, [handleSaveProject, saveStatus]);

  useEffect(() => {
    if (selectedId) setSaveStatus('unsaved');
  }, [activeColor, emissiveInt, metalness, opacity, roughness]);

  const handleResetPose = () => {
    engineRef.current.bonesMap.forEach((b) => b.rotation.set(0, 0, 0));
    setIsPlaying(false);
    setSaveStatus('unsaved');
    refreshBonesMeta();
  };

  const handleImportFiles = async (files) => {
    const eng = engineRef.current;
    const normalizeImportedObject = (root) => {
      if (!settings.autoNormalize || !root) return;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      if (!Number.isFinite(size.x) || size.lengthSq() < 1e-8) return;
      const scale = 3.0 / Math.max(size.x, size.y, size.z, 0.001);
      const center = box.getCenter(new THREE.Vector3());
      root.position.sub(center).multiplyScalar(scale);
      root.scale.multiplyScalar(scale);
      root.updateMatrixWorld(true);
    };
    for (const file of Array.from(files)) {
      const ext = file.name.split('.').pop().toLowerCase();
      try {
        if (ext === 'glb' || ext === 'gltf') {
          const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
          const url = URL.createObjectURL(file);
          setImportProgress({ name: file.name, progress: 0 });
          try {
            const gltf = await new GLTFLoader().loadAsync(url, (event) => {
              if (event.total) setImportProgress({ name: file.name, progress: Math.round((event.loaded / event.total) * 100) });
            });
            URL.revokeObjectURL(url);
            const root = gltf.scene;
            if (settings.autoNormalize) {
              const box = new THREE.Box3().setFromObject(root);
              const size = box.getSize(new THREE.Vector3());
              if (Number.isFinite(size.x) && size.lengthSq() > 1e-8) {
                const s = 3.0 / Math.max(size.x, size.y, size.z, 0.001);
                const center = box.getCenter(new THREE.Vector3());
                root.position.sub(center).multiplyScalar(s);
                root.scale.multiplyScalar(s);
                root.updateMatrixWorld(true);
              }
            }
            const importedRoot = gltf.scene;
            importedRoot.traverse((child) => {
              if (!child.isMesh) return;
              const triCount = child.geometry ? getTriCount(child.geometry) : 0;
              if (child.geometry?.attributes?.position && triCount <= 300000) {
                child.geometry.computeVertexNormals();
                if (triCount <= 120000) smoothWeldedNormals(child.geometry);
                else if (child.geometry.attributes.normal) child.geometry.attributes.normal.needsUpdate = true;
              }
              child.castShadow = triCount <= 120000;
              child.receiveShadow = triCount <= 120000;
              child.frustumCulled = true;
              const materials = Array.isArray(child.material) ? child.material : [child.material];
              materials.forEach((mat) => {
                if (!mat) return;
                mat.side = mat.side ?? THREE.DoubleSide;
                mat.needsUpdate = true;
                if (mat.map) {
                  mat.map.colorSpace = THREE.SRGBColorSpace;
                  mat.map.needsUpdate = true;
                }
              });
              if (!child.material) child.material = new THREE.MeshStandardMaterial({ color: '#b8bec8', roughness, metalness });
              child.geometry?.computeBoundingBox();
              child.geometry?.computeBoundingSphere();
            });
            const id = uid('imp');
            importedRoot.userData = { id, name: file.name, kind: 'imported', layerId: activeLayerId };
            assignImportedColorLayers(importedRoot);
            importedRoot.traverse((c) => {
              if (c.isBone) registerBoneVisual(c, uid('bone'));
            });
            eng.scene.add(importedRoot); eng.objectsMap.set(id, importedRoot);
            setSelectedId(id); setHasInteracted(true);
            refreshSceneMeta(); refreshBonesMeta();
            toast(`${isRTL ? 'تم استيراد' : 'Imported'} ${file.name}`, 'success');
          } catch (error) {
            URL.revokeObjectURL(url);
            toast(error.message, 'error');
          } finally {
            setImportProgress(null);
          }
        } else if (ext === 'obj') {
          const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
          let obj;
          const mtlFile = Array.from(files).find((candidate) => candidate.name.toLowerCase().endsWith('.mtl'));
          if (mtlFile) {
            const { MTLLoader } = await import('three/examples/jsm/loaders/MTLLoader.js');
            const mtl = new MTLLoader().parse(await mtlFile.text(), '');
            mtl.preload();
            obj = new OBJLoader().setMaterials(mtl).parse(await file.text());
          } else {
            obj = new OBJLoader().parse(await file.text());
          }
          obj.traverse((child) => {
            if (!child.isMesh) return;
            if (child.geometry?.attributes?.position) {
              child.geometry.computeVertexNormals();
              smoothWeldedNormals(child.geometry);
            }
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            if (!child.material || mats.every((mat) => !mat)) {
              child.material = new THREE.MeshStandardMaterial({ color: activeColor, roughness, metalness, side: THREE.DoubleSide });
            }
            child.castShadow = true;
            child.receiveShadow = true;
          });
          const id = uid('imp');
          obj.userData = { id, name: file.name, kind: 'imported', layerId: activeLayerId };
          assignImportedColorLayers(obj);
          normalizeImportedObject(obj);
          eng.scene.add(obj); eng.objectsMap.set(id, obj);
          setSelectedId(id); setHasInteracted(true); refreshSceneMeta();
        } else if (ext === 'stl') {
          const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
          const geo = new STLLoader().parse(await file.arrayBuffer());
          geo.computeVertexNormals();
          smoothWeldedNormals(geo);
          const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: activeColor, roughness: 0.5, metalness: 0, side: THREE.DoubleSide }));
          const id = uid('imp'); mesh.userData = { id, name: file.name, kind: 'imported', layerId: activeLayerId };
          assignImportedColorLayers(mesh);
          normalizeImportedObject(mesh);
          eng.scene.add(mesh); eng.objectsMap.set(id, mesh);
          setSelectedId(id); setHasInteracted(true); refreshSceneMeta();
        } else if (ext === 'ply') {
          const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
          const geo = new PLYLoader().parse(await file.arrayBuffer());
          geo.computeVertexNormals();
          smoothWeldedNormals(geo);
          const hasVertexColor = !!geo.attributes.color;
          const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
            color: hasVertexColor ? '#ffffff' : activeColor,
            vertexColors: hasVertexColor,
            roughness,
            metalness,
            side: THREE.DoubleSide,
          }));
          const id = uid('imp'); mesh.userData = { id, name: file.name, kind: 'imported', layerId: activeLayerId };
          assignImportedColorLayers(mesh);
          normalizeImportedObject(mesh);
          eng.scene.add(mesh); eng.objectsMap.set(id, mesh);
          setSelectedId(id); setHasInteracted(true); refreshSceneMeta();
        } else if (ext === 'fbx') {
          const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
          const obj = new FBXLoader().parse(await file.arrayBuffer(), '');
          obj.traverse((child) => {
            if (!child.isMesh) return;
            child.geometry?.computeVertexNormals();
            if (child.geometry?.attributes?.position) smoothWeldedNormals(child.geometry);
            child.castShadow = true;
            child.receiveShadow = true;
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            if (!child.material || mats.every((mat) => !mat)) {
              child.material = new THREE.MeshStandardMaterial({ color: activeColor, roughness, metalness, side: THREE.DoubleSide });
            }
          });
          const id = uid('imp');
          obj.userData = { id, name: file.name, kind: 'imported', layerId: activeLayerId };
          assignImportedColorLayers(obj);
          normalizeImportedObject(obj);
          eng.scene.add(obj); eng.objectsMap.set(id, obj);
          setSelectedId(id); setHasInteracted(true); refreshSceneMeta();
        } else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
          const tex = new THREE.TextureLoader().load(URL.createObjectURL(file));
          tex.colorSpace = THREE.SRGBColorSpace;
          const plane = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
          const id = uid('ref'); plane.position.set(0, 1.5, -1.5); plane.userData = { id, name: file.name, kind: 'ref', layerId: activeLayerId };
          eng.scene.add(plane); eng.objectsMap.set(id, plane);
          setHasInteracted(true); refreshSceneMeta();
        }
      } catch (err) { toast(err.message, 'error'); }
    }
  };

  const handleExportGLB = async () => {
    try {
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
      const eng = engineRef.current;
      const items = [...eng.objectsMap.values()].filter((object) => object.visible);
      let hasSkinnedMesh = false;
      items.forEach((object) => object.traverse((child) => {
        if (child.isSkinnedMesh) hasSkinnedMesh = true;
      }));
      if (hasSkinnedMesh && eng.bonesGroup.children.length) items.push(eng.bonesGroup);
      const gizmos = [];
      eng.scene.traverse((child) => {
        if (child.userData?.kind === 'boneGizmo') {
          gizmos.push([child, child.visible]);
          child.visible = false;
        }
      });
      const restoreGizmos = () => gizmos.forEach(([gizmo, visible]) => { gizmo.visible = visible; });
      new GLTFExporter().parse(items, (res) => {
        restoreGizmos();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([res], { type: 'model/gltf-binary' }));
        a.download = 'aetherform_v3.glb'; a.click();
        toast('Exported .GLB', 'success');
      }, (error) => {
        restoreGizmos();
        toast(error.message, 'error');
      }, { binary: true });
    } catch (error) {
      toast(error.message, 'error');
    }
  };

  const handleExportOBJ = async () => {
    try {
      const { OBJExporter } = await import('three/examples/jsm/exporters/OBJExporter.js');
      const grp = new THREE.Group();
      engineRef.current.objectsMap.forEach((o) => { if (o.visible) grp.add(o.clone()); });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([new OBJExporter().parse(grp)], { type: 'text/plain' }));
      a.download = 'aetherform_v3.obj'; a.click();
    } catch (error) {
      toast(error.message, 'error');
    }
  };

  const handleExportPNG = () => {
    const eng = engineRef.current;
    const oldBg = eng.scene.background;
    const oldTarget = eng.renderer.getRenderTarget();
    const size = eng.renderer.getDrawingBufferSize(new THREE.Vector2());
    const width = Math.max(1, Math.floor(size.x));
    const height = Math.max(1, Math.floor(size.y));
    const target = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
    });
    target.texture.colorSpace = THREE.SRGBColorSpace;
    if (transparentPng) eng.scene.background = null;
    try {
      eng.renderer.setRenderTarget(target);
      eng.renderer.render(eng.scene, eng.activeCam);
      const pixels = new Uint8Array(width * height * 4);
      eng.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      const image = ctx.createImageData(width, height);
      for (let y = 0; y < height; y++) {
        const sourceStart = (height - 1 - y) * width * 4;
        image.data.set(pixels.subarray(sourceStart, sourceStart + width * 4), y * width * 4);
      }
      ctx.putImageData(image, 0, 0);
      canvas.toBlob((blob) => {
        if (!blob) { toast('PNG export failed', 'error'); return; }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'aetherform_v3.png';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, 'image/png');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      eng.renderer.setRenderTarget(oldTarget);
      eng.scene.background = oldBg;
      target.dispose();
    }
  };

  const handleClearScene = () => {
    const eng = engineRef.current;
    [...eng.undoStack, ...eng.redoStack].forEach((command) => command.dispose?.());
    eng.undoStack = [];
    eng.redoStack = [];
    setHistoryInfo({ canUndo: false, canRedo: false });
    eng.objectsMap.forEach((o) => {
      eng.scene.remove(o);
      disposeModifierBases(eng, o);
      disposeMeshResources(o);
    });
    eng.objectsMap.clear(); eng.bonesMap.clear(); eng.boneGizmos.clear(); eng.rootBones = [];
    eng.modifierBaseGeometries.clear();
    while (eng.bonesGroup.children.length) eng.bonesGroup.remove(eng.bonesGroup.children[0]);
    if (eng.skeletonHelper) { eng.scene.remove(eng.skeletonHelper); eng.skeletonHelper = null; }
    setSelectedId(null); setSelectedBoneId(null); setKeyframes([]); setIsPlaying(false); setHasInteracted(false);
    refreshSceneMeta(); refreshBonesMeta(); refreshOverlays();
  };

  const handleDeleteObject = (id) => {
    const eng = engineRef.current;
    const object = eng.objectsMap.get(id);
    if (!object) return;
    eng.scene.remove(object);
    disposeModifierBases(eng, object);
    disposeMeshResources(object);
    eng.objectsMap.delete(id);
    if (selectedId === id) setSelectedId(null);
    refreshSceneMeta();
    refreshOverlays();
  };

  const handleJoystickNudge = (dx, dy) => {
    const eng = engineRef.current;
    const bone = selectedBoneId ? eng.bonesMap.get(selectedBoneId) : null;
    const obj = !bone && selectedId ? eng.objectsMap.get(selectedId) : null;
    if (bone) {
      bone.rotation.y += dx * 0.12; bone.rotation.x += dy * 0.12;
      refreshBonesMeta();
      setSaveStatus('unsaved');
    } else if (obj) {
      if (joystickMode === 'move') { obj.position.x += dx * 0.12; obj.position.y -= dy * 0.12; }
      else if (joystickMode === 'rotate') { obj.rotation.y += dx * 0.1; obj.rotation.x += dy * 0.1; }
      else obj.scale.setScalar(Math.max(0.1, obj.scale.x + (dx - dy) * 0.05));
      setSaveStatus('unsaved');
    } else {
      eng.controls.target.x += dx * 0.15; eng.controls.target.y -= dy * 0.15;
    }
  };

  // True Color SV Square
  const rgb = useMemo(() => hexToRgb(activeColor), [activeColor]);
  const hsv = useMemo(() => rgbToHsv(rgb.r, rgb.g, rgb.b), [rgb]);
  useEffect(() => {
    const c = svCanvasRef.current;
    if (!c || rightTab !== 'color') return;
    const ctx = c.getContext('2d');
    ctx.fillStyle = `hsl(${hsv.h}, 100%, 50%)`; ctx.fillRect(0, 0, c.width, c.height);
    const wg = ctx.createLinearGradient(0, 0, c.width, 0); wg.addColorStop(0, '#fff'); wg.addColorStop(1, 'transparent');
    ctx.fillStyle = wg; ctx.fillRect(0, 0, c.width, c.height);
    const bg = ctx.createLinearGradient(0, 0, 0, c.height); bg.addColorStop(0, 'transparent'); bg.addColorStop(1, '#000');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, c.width, c.height);
  }, [hsv.h, rightTab]);

  const onSvPointer = (e) => {
    const c = svCanvasRef.current; if (!c) return;
    const r = c.getBoundingClientRect();
    const s = clamp(((e.clientX - r.left) / r.width) * 100, 0, 100);
    const v = clamp((1 - (e.clientY - r.top) / r.height) * 100, 0, 100);
    const n = hsvToRgb(hsv.h, s, v);
    setActiveColor(rgbToHex(n.r, n.g, n.b));
  };

  // ============================================================================
  // 11. RENDER STUDIO UI
  // ============================================================================

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'} className="relative w-full h-screen overflow-hidden select-none bg-[#0d0f14] text-slate-100" style={{ fontFamily: 'system-ui, sans-serif' }}>
      <input ref={fileInputRef} type="file" multiple accept=".glb,.gltf,.obj,.mtl,.fbx,.stl,.ply,.png,.jpg,.jpeg,.webp,.json" onChange={(e) => e.target.files && handleImportFiles(e.target.files)} className="hidden" />

      {/* FULL-BLEED 3D VIEWPORT */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {importProgress && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 w-72 rounded-xl border border-[#283044] bg-[#151922]/95 px-3 py-2 shadow-2xl">
          <div className="flex justify-between gap-2 text-[10px]"><span className="truncate">{importProgress.name}</span><span>{importProgress.progress}%</span></div>
          <div className="mt-1 h-1 overflow-hidden rounded bg-[#283044]"><div className="h-full bg-[#22d3ee] transition-all" style={{ width: `${importProgress.progress}%` }} /></div>
        </div>
      )}

      {/* EMPTY STATE HINT */}
      {!hasInteracted && objectsMeta.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
          <div className="pointer-events-auto max-w-md rounded-2xl border border-[#283044] bg-[#151922]/85 backdrop-blur-md p-6 text-center shadow-2xl space-y-3">
            <Sparkles className="w-8 h-8 text-[#4f8cff] mx-auto" />
            <h2 className="text-base font-bold">{t.emptyTitle}</h2>
            <p className="text-xs text-slate-300 leading-relaxed">{t.emptyBody}</p>
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <button onClick={() => setShowShapeMenu(true)} className="px-3.5 py-2 rounded-lg bg-[#4f8cff]/20 border border-[#4f8cff]/50 text-[#4f8cff] text-xs font-bold flex items-center gap-1.5"><Box className="w-4 h-4" />{t.addShape}</button>
              <button onClick={() => fileInputRef.current?.click()} className="px-3.5 py-2 rounded-lg bg-white/10 border border-[#283044] text-xs font-bold flex items-center gap-1.5"><Upload className="w-4 h-4" />{t.importBtn}</button>
              <button onClick={() => { setTool('draw'); setHasInteracted(true); }} className="px-3.5 py-2 rounded-lg bg-[#22d3ee]/15 border border-[#22d3ee]/40 text-[#22d3ee] text-xs font-bold flex items-center gap-1.5"><PenTool className="w-4 h-4" />{t.startDraw}</button>
            </div>
          </div>
        </div>
      )}

      {/* WEBGL LOST BANNER */}
      {webglLost && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="rounded-xl border border-rose-500/50 bg-[#151922] p-5 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
            <p className="text-sm">{t.webglLost}</p>
            <button onClick={() => window.location.reload()} className="px-4 py-1.5 rounded-lg bg-rose-500 text-white text-xs font-bold">{t.retry}</button>
          </div>
        </div>
      )}

      {/* TOP BAR */}
      <header className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between gap-2 px-3 py-2 border-b border-[#283044] bg-[#151922]/90 backdrop-blur-md">
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#0d0f14] border border-[#283044]">
            <Sparkles className="w-4 h-4 text-[#4f8cff]" />
            <span className="text-xs font-bold hidden sm:inline">{t.appName}</span>
            <span className="text-[9px] text-[#22d3ee] font-mono">{t.version}</span>
          </div>
          <button onClick={handleClearScene} title={t.newProject} className="px-2 py-1 rounded-md border border-[#283044] bg-white/5 hover:border-[#4f8cff] text-[11px] flex items-center gap-1"><Plus className="w-3.5 h-3.5" /><span className="hidden md:inline">{t.newProject}</span></button>
          <button onClick={() => setShowShapeMenu((s) => !s)} className="px-2 py-1 rounded-md bg-[#4f8cff]/15 border border-[#4f8cff]/40 text-[#4f8cff] text-[11px] font-bold flex items-center gap-1"><Box className="w-3.5 h-3.5" /><span className="hidden sm:inline">{t.addShape}</span></button>
        </div>

        <div className="flex items-center gap-1">
          <button onClick={handleUndo} disabled={!historyInfo.canUndo} className="p-1.5 rounded hover:bg-white/10 disabled:opacity-30"><Undo2 className="w-4 h-4" /></button>
          <button onClick={handleRedo} disabled={!historyInfo.canRedo} className="p-1.5 rounded hover:bg-white/10 disabled:opacity-30"><Redo2 className="w-4 h-4" /></button>
          <div className="h-4 w-px bg-[#283044] mx-1" />
          <button onClick={() => setMirror((m) => ({ ...m, x: false, y: false, z: false }))} className={`px-2 py-1 rounded text-[10px] font-bold border ${!mirror.x && !mirror.y && !mirror.z ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' : 'border-transparent text-slate-400'}`}>{t.mirrorSingle}</button>
          <button onClick={() => setMirror((m) => ({ ...m, x: !m.x }))} className={`px-2 py-1 rounded text-[10px] font-bold border ${mirror.x ? 'bg-[#f59e0b]/20 text-[#f59e0b] border-[#f59e0b]/50' : 'border-transparent text-slate-400'}`}>X ↔</button>
        </div>

        <div className="flex items-center gap-1">
          <button onClick={() => setLang((l) => (l === 'ar' ? 'en' : 'ar'))} className="px-2 py-1 rounded border border-[#283044] text-[10px] font-bold flex items-center gap-1"><Globe className="w-3.5 h-3.5 text-[#22d3ee]" />{lang === 'ar' ? 'EN' : 'عربي'}</button>
          <button onClick={() => fileInputRef.current?.click()} title={t.importBtn} className="p-1.5 rounded hover:bg-white/10"><Upload className="w-4 h-4" /></button>
          <button onClick={handleSaveProject} title={t.saveBtn} aria-label={t.saveBtn} className="px-2 py-1 rounded border border-[#283044] hover:border-[#4f8cff] text-[10px] font-bold flex items-center gap-1.5">
            <Save className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{saveStatus === 'saving' ? t.saving : saveStatus === 'saved' ? t.saved : t.unsaved}</span>
          </button>
          <button onClick={() => setShowExport(true)} title={t.exportBtn} className="p-1.5 rounded hover:bg-white/10 text-[#4f8cff]"><Download className="w-4 h-4" /></button>
          <button onClick={() => setShowSettings(true)} title={t.settings} className="p-1.5 rounded hover:bg-white/10"><Settings className="w-4 h-4" /></button>
          <button onClick={() => setRightOpen((o) => !o)} className="p-1.5 rounded hover:bg-white/10">{rightOpen ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}</button>
        </div>
      </header>

      {/* ADD PRIMITIVE POPOVER */}
      {showShapeMenu && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 w-72 rounded-2xl border border-[#283044] bg-[#151922]/95 backdrop-blur-md p-3 shadow-2xl">
          <div className="flex justify-between items-center mb-2"><span className="text-xs font-bold">{t.addShape}</span><button onClick={() => setShowShapeMenu(false)}><X className="w-4 h-4" /></button></div>
          <div className="grid grid-cols-2 gap-1.5">
            {Object.keys(t.shapes).map((k) => (
              <button key={k} onClick={() => handleAddPrimitive(k)} className="py-2 px-2 rounded-lg border border-[#283044] bg-[#0d0f14] hover:border-[#4f8cff] text-xs">{t.shapes[k]}</button>
            ))}
          </div>
        </div>
      )}

      {/* VERTICAL TOOL RAIL */}
      <aside className={`absolute ${isRTL ? 'right-3' : 'left-3'} top-16 z-20 flex flex-col gap-1 p-1.5 rounded-xl border border-[#283044] bg-[#151922]/90 backdrop-blur-md shadow-xl`}>
        {[
          { id: 'draw', icon: PenTool, label: t.drawTool, tab: 'tool' },
          { id: 'sketch', icon: PenTool, label: isRTL ? 'رسم سكتش طبيعي على ورقة' : 'Natural Sketch Layer', tab: 'tool', accent: '#e6b89c' },
          { id: 'shape', icon: PaintBucket, label: t.shapeTool, tab: 'tool', accent: '#22d3ee' },
          { id: 'sculpt', icon: Hammer, label: t.sculptTool, tab: 'sculpt', accent: '#22d3ee' },
          { id: 'select', icon: MousePointer2, label: t.selectTool, tab: 'scene' },
          { id: 'bone', icon: Bone, label: t.boneTool, tab: 'bones', accent: '#a78bfa' },
          { id: 'eyedropper', icon: Pipette, label: t.eyedropper, tab: 'color' },
          { id: 'erase', icon: Eraser, label: t.eraseTool, tab: 'scene', accent: '#fb7185' },
        ].map((item) => {
          const Icon = item.icon;
          const act = tool === item.id;
          return (
            <button key={item.id} title={item.label} onClick={() => { setTool(item.id); if (item.tab) setRightTab(item.tab); }}
              className={`p-2 rounded-lg border transition ${act ? 'bg-white/10 text-white border-[#4f8cff]' : 'border-transparent text-slate-400 hover:bg-white/5'}`}
              style={act && item.accent ? { borderColor: item.accent, color: item.accent } : undefined}>
              <Icon className="w-4 h-4" />
            </button>
          );
        })}
      </aside>

      {/* RIGHT INSPECTOR */}
      {rightOpen && (
        <aside className={`studio-inspector absolute ${isRTL ? 'left-3' : 'right-3'} top-16 bottom-20 z-20 w-72 sm:w-80 flex flex-col rounded-xl border border-[#283044] bg-[#151922]/92 backdrop-blur-md shadow-2xl overflow-hidden`}>
          <div className="flex border-b border-[#283044] bg-[#0d0f14]/60 text-[10px]">
            {[
              { id: 'tool', label: t.tabTool, icon: Sliders },
              { id: 'sculpt', label: t.tabSculpt, icon: Hammer },
              { id: 'topo', label: t.tabTopo, icon: Grid3x3 },
              { id: 'bones', label: t.tabBones, icon: Bone },
              { id: 'color', label: t.tabColor, icon: Palette },
              { id: 'scene', label: t.tabScene, icon: Layers },
            ].map((tb) => {
              const Icon = tb.icon;
              return (
                <button key={tb.id} onClick={() => setRightTab(tb.id)} className={`flex-1 flex flex-col items-center gap-0.5 py-2 border-b-2 ${rightTab === tb.id ? 'border-[#4f8cff] text-[#4f8cff] bg-[#4f8cff]/5' : 'border-transparent text-slate-400'}`}>
                  <Icon className="w-3.5 h-3.5" /><span>{tb.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
            {/* DRAW TOOL TAB */}
            {rightTab === 'tool' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1">
                  {[{ id: 'camera', l: t.planeCamera }, { id: 'surface', l: t.planeSurface }, { id: 'xz', l: t.planeXZ }, { id: 'xy', l: t.planeXY }].map((pm) => (
                    <button key={pm.id} onClick={() => setPlaneMode(pm.id)} className={`py-1.5 rounded border text-[11px] ${planeMode === pm.id ? 'border-[#4f8cff] bg-[#4f8cff]/15 text-[#4f8cff]' : 'border-[#283044] bg-[#0d0f14]'}`}>{pm.l}</button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {CROSS_SECTIONS.map((cs) => (
                    <button key={cs.id} onClick={() => setDrawOpts((o) => ({ ...o, crossSection: cs.id }))} className={`py-1.5 rounded border text-[10px] ${drawOpts.crossSection === cs.id ? 'border-[#22d3ee] bg-[#22d3ee]/15 text-[#22d3ee]' : 'border-[#283044] bg-[#0d0f14]'}`}>{isRTL ? cs.nameAr : cs.nameEn}</button>
                  ))}
                </div>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.thickness}</span><span>{drawOpts.radius.toFixed(3)}</span></div><input type="range" min="0.01" max="0.25" step="0.005" value={drawOpts.radius} onChange={(e) => setDrawOpts((o) => ({ ...o, radius: +e.target.value }))} className="w-full accent-[#4f8cff]" /></label>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.depth}</span><span>{drawOpts.depth.toFixed(2)}</span></div><input type="range" min="0.15" max="2.0" step="0.05" value={drawOpts.depth} onChange={(e) => setDrawOpts((o) => ({ ...o, depth: +e.target.value }))} className="w-full accent-[#4f8cff]" /></label>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.smoothing}</span><span>{Math.round(drawOpts.stabilization * 100)}%</span></div><input type="range" min="0" max="0.9" step="0.05" value={drawOpts.stabilization} onChange={(e) => setDrawOpts((o) => ({ ...o, stabilization: +e.target.value }))} className="w-full accent-[#4f8cff]" /></label>
                {tool === 'shape' && (
                  <div className="grid grid-cols-1 gap-2 pt-2 border-t border-[#283044]">
                    <label className="block space-y-1"><div className="flex justify-between"><span>{t.shapeDepth}</span><span>{drawOpts.shapeDepth.toFixed(2)}</span></div><input type="range" min="0.05" max="2.5" step="0.05" value={drawOpts.shapeDepth} onChange={(e) => setDrawOpts((o) => ({ ...o, shapeDepth: +e.target.value }))} className="w-full accent-[#22d3ee]" /></label>
                    <label className="block space-y-1"><div className="flex justify-between"><span>{t.shapeBevel}</span><span>{drawOpts.shapeBevel.toFixed(2)}</span></div><input type="range" min="0" max="0.2" step="0.01" value={drawOpts.shapeBevel} onChange={(e) => setDrawOpts((o) => ({ ...o, shapeBevel: +e.target.value }))} className="w-full accent-[#22d3ee]" /></label>
                  </div>
                )}
              </div>
            )}

            {/* SCULPT TAB */}
            {rightTab === 'sculpt' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: 'add', l: t.sculptAdd }, { id: 'carve', l: t.sculptCarve },
                    { id: 'erase', l: t.sculptErase }, { id: 'smooth', l: t.sculptSmooth },
                    { id: 'flatten', l: t.sculptFlatten }, { id: 'paint', l: t.sculptPaint },
                    { id: 'crease', l: t.sculptCrease }, { id: 'inflate', l: t.sculptInflate },
                    { id: 'grab', l: t.sculptGrab },
                  ].map((sm) => (
                    <button key={sm.id} onClick={() => { setSculptMode(sm.id); setTool('sculpt'); }} className={`py-2 rounded border text-[11px] font-semibold ${sculptMode === sm.id ? 'border-[#22d3ee] bg-[#22d3ee]/15 text-[#22d3ee]' : 'border-[#283044] bg-[#0d0f14]'}`}>{sm.l}</button>
                  ))}
                </div>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.radius}</span><span>{sculptOpts.radius.toFixed(2)}</span></div><input type="range" min="0.08" max="1.6" step="0.02" value={sculptOpts.radius} onChange={(e) => setSculptOpts((o) => ({ ...o, radius: +e.target.value }))} className="w-full accent-[#22d3ee]" /></label>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.strength}</span><span>{sculptOpts.strength.toFixed(3)}</span></div><input type="range" min="0.01" max="0.25" step="0.005" value={sculptOpts.strength} onChange={(e) => setSculptOpts((o) => ({ ...o, strength: +e.target.value }))} className="w-full accent-[#22d3ee]" /></label>
                <div className="grid grid-cols-2 gap-1">
                  {[['smooth', t.falloffSmooth], ['linear', t.falloffLinear], ['sharp', t.falloffSharp], ['dome', t.falloffDome]].map(([id, label]) => (
                    <button key={id} onClick={() => setSculptOpts((o) => ({ ...o, falloff: id }))} className={`py-1.5 rounded border text-[10px] ${sculptOpts.falloff === id ? 'border-[#22d3ee] bg-[#22d3ee]/15 text-[#22d3ee]' : 'border-[#283044] bg-[#0d0f14]'}`}>{label}</button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-1.5 pt-2 border-t border-[#283044]">
                  <label className="flex justify-between"><span>{t.pressureSize}</span><input type="checkbox" checked={sculptOpts.pressureSize} onChange={(e) => setSculptOpts((o) => ({ ...o, pressureSize: e.target.checked }))} /></label>
                  <label className="flex justify-between"><span>{t.pressureStrength}</span><input type="checkbox" checked={sculptOpts.pressureStrength} onChange={(e) => setSculptOpts((o) => ({ ...o, pressureStrength: e.target.checked }))} /></label>
                </div>
              </div>
            )}

            {/* TOPOLOGY & AUTO-GRID TAB */}
            {rightTab === 'topo' && (
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-slate-300">{t.topoOverlays}</div>
                <div className="grid grid-cols-1 gap-1.5">
                  <button onClick={() => setTopoOpts((o) => ({ ...o, wire: !o.wire }))} className={`py-1.5 rounded border ${topoOpts.wire ? 'border-[#4f8cff] bg-[#4f8cff]/15 text-[#4f8cff]' : 'border-[#283044] bg-[#0d0f14]'}`}>{t.stdWireframe}</button>
                  <button onClick={() => setTopoOpts((o) => ({ ...o, cage: !o.cage }))} className={`py-1.5 rounded border ${topoOpts.cage ? 'border-[#4f8cff] bg-[#4f8cff]/15 text-[#4f8cff]' : 'border-[#283044] bg-[#0d0f14]'}`}>{t.deepCage}</button>
                  <button onClick={() => setTopoOpts((o) => ({ ...o, autoTris: !o.autoTris }))} className={`py-1.5 rounded border ${topoOpts.autoTris ? 'border-[#22d3ee] bg-[#22d3ee]/15 text-[#22d3ee]' : 'border-[#283044] bg-[#0d0f14]'}`}>{t.autoTrisOverlay}</button>
                </div>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.lineOpacity}</span><span>{Math.round(topoOpts.opacity * 100)}%</span></div><input type="range" min="0.1" max="1" step="0.05" value={topoOpts.opacity} onChange={(e) => setTopoOpts((o) => ({ ...o, opacity: +e.target.value }))} className="w-full accent-[#22d3ee]" /></label>
                <div className="pt-2 border-t border-[#283044] space-y-2">
                  <div className="text-[11px] font-bold text-slate-300">{t.topoOps}</div>
                  <button onClick={() => handleSubdivideSelected(false)} className="w-full py-2 rounded border border-[#4f8cff]/40 bg-[#4f8cff]/15 text-[#4f8cff] font-semibold">{t.subdivNormal}</button>
                  <button onClick={() => handleSubdivideSelected(true)} className="w-full py-2 rounded border border-[#22d3ee]/40 bg-[#22d3ee]/15 text-[#22d3ee] font-semibold">{t.subdivDeep}</button>
                  <label className="block space-y-1">
                    <div className="flex justify-between"><span>{t.triangleTarget}</span><span>{triangleTarget.toLocaleString()}</span></div>
                    <input type="range" min="10000" max="400000" step="10000" value={triangleTarget} onChange={(e) => setTriangleTarget(+e.target.value)} className="w-full accent-[#22d3ee]" />
                  </label>
                  <button onClick={handleIncreaseDensityToTarget} className="w-full py-2 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 font-semibold">{t.increaseDensity}</button>
                </div>
                <div className="pt-2 border-t border-[#283044] space-y-2">
                  <div className="text-[11px] font-bold text-slate-300">{isRTL ? 'معدّلات غير تدميرية' : 'Non-destructive Modifiers'}</div>
                  <div className="flex gap-1">
                    <select value={modifierType} onChange={(e) => setModifierType(e.target.value)} className="min-w-0 flex-1 p-1.5 rounded border border-[#283044] bg-[#0d0f14]">
                      <option value="subdivision">{isRTL ? 'تقسيم ناعم' : 'Subdivision'}</option>
                      <option value="mirror">{isRTL ? 'تماثل' : 'Mirror'}</option>
                      <option value="smooth">{isRTL ? 'تنعيم هندسي' : 'Smooth'}</option>
                      <option value="decimate">{isRTL ? 'تقليل المضلعات' : 'Decimate'}</option>
                    </select>
                    <button onClick={handleAddModifier} disabled={!selectedModifierMesh} className="px-2 rounded border border-[#4f8cff]/40 text-[#4f8cff] disabled:opacity-40">{isRTL ? 'إضافة' : 'Add'}</button>
                  </div>
                  {!selectedModifierMesh && <p className="text-[10px] text-slate-500">{t.selectMeshFirst}</p>}
                  {(selectedModifierMesh?.userData.modifiers || []).map((modifier, index, stack) => (
                    <div key={modifier.id} className="space-y-1.5 rounded border border-[#283044] bg-[#0d0f14] p-2">
                      <div className="flex items-center gap-1">
                        <input type="checkbox" checked={modifier.enabled} onChange={(e) => handleUpdateModifier(modifier.id, { enabled: e.target.checked })} aria-label={isRTL ? 'تفعيل المعدّل' : 'Enable modifier'} />
                        <span className="min-w-0 flex-1 truncate font-semibold">
                          {modifier.type === 'subdivision' ? (isRTL ? 'تقسيم ناعم' : 'Subdivision')
                            : modifier.type === 'mirror' ? (isRTL ? 'تماثل' : 'Mirror')
                              : modifier.type === 'smooth' ? (isRTL ? 'تنعيم هندسي' : 'Smooth')
                                : (isRTL ? 'تقليل المضلعات' : 'Decimate')}
                        </span>
                        <button onClick={() => handleMoveModifier(modifier.id, -1)} disabled={index === 0} aria-label={isRTL ? 'تحريك لأعلى' : 'Move up'} className="px-1 disabled:opacity-30">↑</button>
                        <button onClick={() => handleMoveModifier(modifier.id, 1)} disabled={index === stack.length - 1} aria-label={isRTL ? 'تحريك لأسفل' : 'Move down'} className="px-1 disabled:opacity-30">↓</button>
                        <button onClick={() => handleRemoveModifier(modifier.id)} aria-label={isRTL ? 'حذف المعدّل' : 'Remove modifier'} className="px-1 text-rose-300">×</button>
                      </div>
                      {modifier.type === 'subdivision' && (
                        <label className="flex items-center justify-between gap-2 text-[10px]">
                          <span>{isRTL ? 'المستوى' : 'Level'}</span>
                          <select value={modifier.levels} onChange={(e) => handleUpdateModifier(modifier.id, { levels: +e.target.value })} className="p-1 rounded border border-[#283044] bg-[#151922]">
                            <option value="1">1</option><option value="2">2</option>
                          </select>
                        </label>
                      )}
                      {modifier.type === 'mirror' && (
                        <div className="flex gap-1">
                          <select value={modifier.axis} onChange={(e) => handleUpdateModifier(modifier.id, { axis: e.target.value })} className="flex-1 p-1 rounded border border-[#283044] bg-[#151922]">
                            <option value="x">X</option><option value="y">Y</option><option value="z">Z</option>
                          </select>
                          <label className="flex items-center gap-1">{isRTL ? 'إزاحة' : 'Offset'}
                            <input type="number" step="0.1" value={modifier.offset} onChange={(e) => handleUpdateModifier(modifier.id, { offset: Number(e.target.value) })} className="w-16 p-1 rounded border border-[#283044] bg-[#151922]" />
                          </label>
                        </div>
                      )}
                      {modifier.type === 'smooth' && (
                        <label className="flex items-center justify-between gap-2 text-[10px]">
                          <span>{isRTL ? 'القوة' : 'Strength'}</span>
                          <select value={modifier.factor} onChange={(e) => handleUpdateModifier(modifier.id, { factor: +e.target.value })} className="p-1 rounded border border-[#283044] bg-[#151922]">
                            <option value="0.1">10%</option><option value="0.2">20%</option><option value="0.4">40%</option><option value="0.6">60%</option>
                          </select>
                        </label>
                      )}
                      {modifier.type === 'decimate' && (
                        <label className="flex items-center justify-between gap-2 text-[10px]">
                          <span>{isRTL ? 'الإبقاء على الرؤوس' : 'Keep vertices'}</span>
                          <select value={modifier.keepRatio} onChange={(e) => handleUpdateModifier(modifier.id, { keepRatio: +e.target.value })} className="p-1 rounded border border-[#283044] bg-[#151922]">
                            <option value="0.3">30%</option><option value="0.5">50%</option><option value="0.7">70%</option><option value="0.9">90%</option>
                          </select>
                        </label>
                      )}
                    </div>
                  ))}
                  <button onClick={handleApplyModifiers} disabled={!selectedModifierMesh?.userData.modifiers?.length} className="w-full py-1.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 disabled:opacity-40">
                    {isRTL ? 'تطبيق المعدّلات على الشبكة' : 'Apply Modifiers'}
                  </button>
                  <p className="text-[9px] leading-relaxed text-slate-500">
                    {isRTL ? 'التقسيم هنا مثلثي بخوارزمية نقطة المنتصف ومحدود بمستويين. التماثل يعكس الشبكة كاملة دون قصّ أو لحام للمنتصف، والتنعيم لابلاسي. تقليل المضلعات لا يدعم الشبكات المرتبطة بالعظام أو مفاتيح الشكل.' : 'Subdivision uses midpoint triangle splitting (max 2 levels). Mirror reflects the full mesh without bisect/clipping; Smooth is Laplacian. Decimate does not support skinned meshes or shape keys.'}
                  </p>
                </div>
              </div>
            )}

            {/* BONES & AUTO-RIG TAB */}
            {rightTab === 'bones' && (
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-[#a78bfa]">{t.autoRigTitle}</div>
                <button onClick={() => setSettings((s) => ({ ...s, showBones: !s.showBones }))} className={`w-full py-1.5 rounded border text-[11px] ${settings.showBones ? 'border-[#a78bfa] bg-[#a78bfa]/15 text-[#a78bfa]' : 'border-[#283044] bg-[#0d0f14] text-slate-400'}`}>
                  {settings.showBones ? (isRTL ? 'إخفاء العظام' : 'Hide Bones') : (isRTL ? 'إظهار العظام' : 'Show Bones')}
                </button>
                <select value={rigTemplate} onChange={(e) => setRigTemplate(e.target.value)} className="w-full p-2 rounded border border-[#283044] bg-[#0d0f14] text-xs">
                  <option value="humanoid">{t.templateHumanoid}</option>
                  <option value="quadruped">{t.templateQuad}</option>
                  <option value="chain">{t.templateChain}</option>
                  <option value="root">{t.templateRoot}</option>
                </select>
                <label className="block space-y-1"><div className="flex justify-between"><span>{t.weightSharpness}</span><span>{weightSharpness.toFixed(1)}</span></div><input type="range" min="1" max="6" step="0.2" value={weightSharpness} onChange={(e) => setWeightSharpness(+e.target.value)} className="w-full accent-[#a78bfa]" /></label>
                <button onClick={() => handleAutoRigAndBind(true)} className="w-full py-2 rounded-lg bg-[#a78bfa]/25 border border-[#a78bfa]/60 text-white font-bold">{t.autoRigBind}</button>
                <div className="flex gap-1.5">
                  <button onClick={() => setTool('bone')} className="flex-1 py-1.5 rounded border border-[#283044] bg-[#0d0f14] text-[10px]">+ {t.addBoneClick}</button>
                  <button onClick={handleResetPose} className="px-2 py-1.5 rounded border border-[#283044] bg-[#0d0f14] text-[10px]">{t.resetPose}</button>
                </div>
                <div className="flex gap-1.5 pt-2 border-t border-[#283044]">
                  <button onClick={handleSaveKeyframe} className="flex-1 py-1.5 rounded border border-[#4f8cff]/40 bg-[#4f8cff]/15 text-[#4f8cff] text-[10px] font-bold">{t.saveKeyframe} ({keyframes.length})</button>
                  <button onClick={() => setIsPlaying((p) => !p)} className="px-3 py-1.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300">{isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}</button>
                </div>
                {bonesMeta.length === 0 ? <p className="text-[11px] text-slate-400">{t.noBones}</p> : (
                  <div className="max-h-32 overflow-y-auto space-y-1">
                    {bonesMeta.map((b) => (
                      <button key={b.id} onClick={() => setSelectedBoneId(b.id)} className={`w-full flex justify-between px-2 py-1 rounded border text-[11px] ${selectedBoneId === b.id ? 'border-[#a78bfa] bg-[#a78bfa]/20' : 'border-[#283044] bg-[#0d0f14]'}`}>
                        <span>{b.name}</span><Bone className="w-3 h-3 text-[#a78bfa]" />
                      </button>
                    ))}
                  </div>
                )}
                {selectedBoneId && (
                  <div className="space-y-1.5 pt-2 border-t border-[#283044]">
                    {['x', 'y', 'z'].map((ax) => {
                      const bone = engineRef.current.bonesMap.get(selectedBoneId);
                      const v = bone ? bone.rotation[ax] : 0;
                      return (
                        <label key={ax} className="block"><div className="flex justify-between uppercase text-[10px]"><span>Rot {ax}</span><span>{v.toFixed(2)}</span></div>
                          <input type="range" min="-3.14" max="3.14" step="0.02" value={v} onChange={(e) => { if (bone) { bone.rotation[ax] = +e.target.value; refreshBonesMeta(); setSaveStatus('unsaved'); } }} className="w-full accent-[#a78bfa]" /></label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TRUE COLOR TAB */}
            {rightTab === 'color' && (
              <div className="space-y-3">
                <canvas ref={svCanvasRef} width={240} height={120} onPointerDown={onSvPointer} onPointerMove={(e) => e.buttons === 1 && onSvPointer(e)} className="w-full h-28 rounded-lg border border-[#283044] cursor-crosshair" />
                <input type="range" min="0" max="360" value={hsv.h} onChange={(e) => { const n = hsvToRgb(+e.target.value, hsv.s, hsv.v); setActiveColor(rgbToHex(n.r, n.g, n.b)); }} className="w-full h-3 rounded appearance-none cursor-pointer" style={{ background: 'linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' }} />
                <div className="flex gap-2">
                  <input type="color" value={activeColor} onChange={(e) => { setActiveColor(e.target.value); pushColorHistory(e.target.value); }} className="w-10 h-8 rounded bg-transparent border border-[#283044]" />
                  <input value={activeColor} onChange={(e) => /^#[0-9a-fA-F]{6}$/.test(e.target.value) && setActiveColor(e.target.value)} className="flex-1 px-2 rounded border border-[#283044] bg-[#0d0f14] font-mono text-xs" />
                </div>
                <div className="flex flex-wrap gap-1">{recentColors.map((c) => <button key={c} onClick={() => setActiveColor(c)} className="w-6 h-6 rounded border border-white/20" style={{ backgroundColor: c }} />)}</div>
                <div className="grid grid-cols-3 gap-1">{MATERIAL_PRESETS.map((mp) => <button key={mp.id} onClick={() => { setActiveColor(mp.color); setRoughness(mp.rough); setMetalness(mp.metal); }} className="py-1 rounded border border-[#283044] bg-[#0d0f14] text-[10px]">{isRTL ? mp.nameAr : mp.nameEn}</button>)}</div>
                <div className="pt-2 border-t border-[#283044] space-y-2">
                  <label className="block space-y-1"><div className="flex justify-between"><span>{t.metalness}</span><span>{Math.round(metalness * 100)}%</span></div><input type="range" min="0" max="1" step="0.01" value={metalness} onChange={(e) => setMetalness(+e.target.value)} className="w-full accent-[#4f8cff]" /></label>
                  <label className="block space-y-1"><div className="flex justify-between"><span>{t.roughness}</span><span>{Math.round(roughness * 100)}%</span></div><input type="range" min="0" max="1" step="0.01" value={roughness} onChange={(e) => setRoughness(+e.target.value)} className="w-full accent-[#4f8cff]" /></label>
                  <label className="block space-y-1"><div className="flex justify-between"><span>{t.emissive}</span><span>{emissiveInt.toFixed(1)}</span></div><input type="range" min="0" max="2" step="0.1" value={emissiveInt} onChange={(e) => setEmissiveInt(+e.target.value)} className="w-full accent-[#4f8cff]" /></label>
                  <label className="block space-y-1"><div className="flex justify-between"><span>{t.opacity}</span><span>{Math.round(opacity * 100)}%</span></div><input type="range" min="0.05" max="1" step="0.01" value={opacity} onChange={(e) => setOpacity(+e.target.value)} className="w-full accent-[#4f8cff]" /></label>
                </div>
              </div>
            )}

            {/* SCENE OUTLINER */}
            {rightTab === 'scene' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between pb-2 border-b border-[#283044]">
                  <span className="font-bold">{isRTL ? 'الطبقات' : 'Layers'}</span>
                  <button onClick={() => {
                    const id = uid('layer');
                    setLayers((p) => [...p, { id, name: `${isRTL ? 'طبقة' : 'Layer'} ${p.length + 1}`, visible: true, locked: false }]);
                    setActiveLayerId(id);
                  }} className="flex items-center gap-1 px-2 py-1 rounded border border-[#4f8cff]/40 text-[#4f8cff]"><Plus className="w-3 h-3" />{isRTL ? 'جديد' : 'New'}</button>
                </div>
                {layers.map((layer) => (
                  <div key={layer.id} className={`flex items-center gap-1 px-2 py-1.5 rounded border ${activeLayerId === layer.id ? 'border-[#4f8cff] bg-[#4f8cff]/10' : 'border-[#283044] bg-[#0d0f14]'}`}>
                    <button onClick={() => setActiveLayerId(layer.id)} className="flex-1 text-right truncate">{layer.name}</button>
                    <button onClick={() => setLayers((p) => p.map((l) => l.id === layer.id ? { ...l, visible: !l.visible } : l))} title={isRTL ? 'إظهار / إخفاء' : 'Show / hide'}>
                      {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button onClick={() => setLayers((p) => p.map((l) => l.id === layer.id ? { ...l, locked: !l.locked } : l))} title={isRTL ? 'قفل / فك القفل' : 'Lock / unlock'} className={layer.locked ? 'text-amber-300' : 'text-slate-500'}>
                      <ShieldAlert className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {objectsMeta.map((o) => (
                  <div key={o.id} onClick={() => setSelectedId(o.id)} className={`flex items-center justify-between px-2 py-1.5 rounded border cursor-pointer ${selectedId === o.id ? 'border-[#4f8cff] bg-[#4f8cff]/15' : 'border-[#283044] bg-[#0d0f14]'}`}>
                    <div className="min-w-0"><div className="truncate font-medium">{o.name}</div><div className="text-[9px] text-slate-500">{o.tris} tris {o.isSkinned ? '• Rigged' : ''}</div></div>
                    <div className="flex gap-1">
                      <button onClick={(e) => { e.stopPropagation(); const obj = engineRef.current.objectsMap.get(o.id); if (obj) { obj.visible = !obj.visible; refreshSceneMeta(); } }}>{o.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}</button>
                      <button onClick={(e) => { e.stopPropagation(); handleDeleteObject(o.id); }} className="hover:text-rose-400"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* FIXED BOTTOM-LEFT 2D TOUCH JOYSTICK (NEVER FLIPS IN RTL) */}
      {showJoystick && (
        <div dir="ltr" className="studio-joystick absolute left-4 bottom-16 z-20 p-2 rounded-2xl border border-[#283044] bg-[#151922]/90 backdrop-blur-md shadow-2xl flex flex-col items-center gap-1">
          <div className="flex gap-1">{['move', 'rotate', 'scale'].map((m) => <button key={m} onClick={() => setJoystickMode(m)} className={`px-1.5 py-0.5 rounded text-[9px] uppercase font-bold ${joystickMode === m ? 'bg-[#4f8cff]/25 text-[#4f8cff]' : 'text-slate-400'}`}>{m}</button>)}</div>
          <div className="grid grid-cols-3 gap-1">
            <div /><button onClick={() => handleJoystickNudge(0, -1)} className="w-8 h-8 rounded-lg bg-[#0d0f14] border border-[#283044]">▲</button><div />
            <button onClick={() => handleJoystickNudge(-1, 0)} className="w-8 h-8 rounded-lg bg-[#0d0f14] border border-[#283044]">◀</button>
            <button onClick={() => handleJoystickNudge(0, 0)} className="w-8 h-8 rounded-lg bg-[#0d0f14] border border-[#283044] text-[#4f8cff] text-[9px]">●</button>
            <button onClick={() => handleJoystickNudge(1, 0)} className="w-8 h-8 rounded-lg bg-[#0d0f14] border border-[#283044]">▶</button>
            <div /><button onClick={() => handleJoystickNudge(0, 1)} className="w-8 h-8 rounded-lg bg-[#0d0f14] border border-[#283044]">▼</button><div />
          </div>
        </div>
      )}

      {/* BOTTOM TELEMETRY */}
      <footer className="studio-status absolute bottom-2 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 px-3.5 py-1.5 rounded-full border border-[#283044] bg-[#151922]/90 backdrop-blur-md text-[10px] shadow-xl">
        <button onClick={() => setShowJoystick((j) => !j)} className="flex items-center gap-1 hover:text-[#4f8cff]"><Gamepad2 className="w-3.5 h-3.5" />{t.joystick}</button>
        <span className="font-mono text-slate-400">{telemetry.fps} FPS · {telemetry.tris} tris · {telemetry.calls} dc</span>
      </footer>

      {/* SETTINGS MODAL */}
      {showSettings && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#283044] bg-[#151922] p-5 space-y-3 text-xs shadow-2xl">
            <div className="flex justify-between items-center"><h2 className="text-sm font-bold">{t.settings}</h2><button onClick={() => setShowSettings(false)}><X className="w-4 h-4" /></button></div>
            <div className="flex justify-between items-center"><span>{t.language}</span><div className="flex gap-1"><button onClick={() => setLang('ar')} className={`px-3 py-1 rounded border ${lang === 'ar' ? 'border-[#4f8cff] bg-[#4f8cff]/20' : 'border-[#283044]'}`}>العربية</button><button onClick={() => setLang('en')} className={`px-3 py-1 rounded border ${lang === 'en' ? 'border-[#4f8cff] bg-[#4f8cff]/20' : 'border-[#283044]'}`}>English</button></div></div>
            <label className="flex justify-between"><span>{t.stylusOnly}</span><input type="checkbox" checked={settings.stylusOnly} onChange={(e) => setSettings((s) => ({ ...s, stylusOnly: e.target.checked }))} /></label>
            <label className="flex justify-between"><span>{t.legacyMode}</span><input type="checkbox" checked={settings.legacyMode} onChange={(e) => setSettings((s) => ({ ...s, legacyMode: e.target.checked }))} /></label>
            <label className="flex justify-between"><span>{t.showGrid}</span><input type="checkbox" checked={settings.showGrid} onChange={(e) => setSettings((s) => ({ ...s, showGrid: e.target.checked }))} /></label>
            <label className="flex justify-between items-center"><span>{t.gridDensity}</span><select value={settings.gridDensity} onChange={(e) => setSettings((s) => ({ ...s, gridDensity: +e.target.value }))} className="px-2 py-1 rounded border border-[#283044] bg-[#0d0f14]">
              <option value="16">16</option>
              <option value="32">32</option>
              <option value="64">{isRTL ? '64 - عالية' : '64 - High'}</option>
              <option value="100">{isRTL ? '100 - فائقة' : '100 - Ultra'}</option>
            </select></label>
            <label className="flex justify-between"><span>{t.bonesVisible}</span><input type="checkbox" checked={settings.showBones} onChange={(e) => setSettings((s) => ({ ...s, showBones: e.target.checked }))} /></label>
            <label className="flex justify-between"><span>{t.shadows}</span><input type="checkbox" checked={settings.shadows} onChange={(e) => setSettings((s) => ({ ...s, shadows: e.target.checked }))} /></label>
            <div className="pt-2 border-t border-[#283044]">
              <div className="text-[11px] font-bold mb-1">{t.diagnostics}</div>
              {diagnostics.length === 0 ? <div className="text-emerald-400 text-[10px]">{t.noErrors}</div> : diagnostics.map((d) => <div key={d.id} className="text-[10px] text-rose-300 font-mono">{d.time}: {d.msg}</div>)}
            </div>
          </div>
        </div>
      )}

      {/* EXPORT MODAL */}
      {showExport && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[#283044] bg-[#151922] p-5 space-y-2.5 text-xs shadow-2xl">
            <div className="flex justify-between items-center"><h2 className="text-sm font-bold">{t.exportBtn}</h2><button onClick={() => setShowExport(false)}><X className="w-4 h-4" /></button></div>
            <button onClick={handleExportGLB} className="w-full py-2.5 rounded-xl bg-[#4f8cff]/20 border border-[#4f8cff]/50 text-[#4f8cff] font-bold">.GLB (Blender / PBR / Rigged)</button>
            <button onClick={handleExportOBJ} className="w-full py-2.5 rounded-xl bg-[#0d0f14] border border-[#283044] font-semibold">.OBJ (Mesh Only)</button>
            <button onClick={handleExportPNG} className="w-full py-2.5 rounded-xl bg-[#0d0f14] border border-[#283044] font-semibold">.PNG Screenshot</button>
            <label className="flex items-center gap-2 text-[11px] text-slate-400"><input type="checkbox" checked={transparentPng} onChange={(e) => setTransparentPng(e.target.checked)} />{t.transparentPng}</label>
          </div>
        </div>
      )}

      {/* TOASTS */}
      <div className="absolute bottom-16 right-4 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((ts) => <div key={ts.id} className="px-3 py-2 rounded-lg border border-[#283044] bg-[#151922]/95 text-xs shadow-xl">{ts.msg}</div>)}
      </div>
    </div>
  );
}

function App() {
  return (
    <StudioErrorBoundary>
      <AetherFormStudio />
    </StudioErrorBoundary>
  );
}

export default App;
