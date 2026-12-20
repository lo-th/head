import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import * as TextureUtils from 'three/addons/utils/WebGLTextureUtils.js';

//import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { mix, pass, renderOutput, smoothstep, uniform, vec3, color, rangeFogFactor, pmremTexture, vec4, mrt, screenUV, velocity, builtinShadowContext,
    texture, uv, positionLocal, Fn, shadow, mul, float  } from 'three/tsl';
import { boxBlur } from 'three/addons/tsl/display/boxBlur.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
//import { traa } from 'three/addons/tsl/display/TRAANode.js';
//import { sss } from 'three/addons/tsl/display/SSSNode.js';
import { chromaticAberration } from 'three/addons/tsl/display/ChromaticAberrationNode.js';

import {GNMHeadModel} from './GNMModel.js';
import {GNMSamplers} from './SemanticSampler.js';
import {GNMScene} from './GNMScene.js';
import {initUI} from './Gui.js';

import {GNMControls} from './GNMControls.js';
import {GNMFaceFitter} from './GNMFaceFitter.js';

import {GNMTexture} from './GNMTexture.js';

let timer, camera, scene, renderer, controls, dirLight, rimLight, pointLight, pool, head;
let renderPipeline, bloomPass;
let raycaster, pointer;

const assetsBase = './assets';
//

const headModelUrl = `${assetsBase}/gnm_head_web.bin`;
const headModelOpenxrUrl = `${assetsBase}/gnm_openxr_head_web.bin`;
const samplersUrl = `${assetsBase}/gnm_samplers_web.bin`;
const uvSidecarUrls = [`${assetsBase}/gnm_head_uvs.bin`];
const skinTextureUrls = [`${assetsBase}/skin.png`];

// Her hooded eye shape, used only when fitting to the painting is unavailable.
//const skinPoseUrls = [`${assetsBase}/gnm_skin_mona_lisa_pose.json`];
const torad = Math.PI / 180;
const WebGpu = true;

let useOpenXR = true;



async function init(){

    timer = new THREE.Timer();
    timer.connect( document );

    scene = new THREE.Scene();

    raycaster = new THREE.Raycaster();
    pointer = new THREE.Vector2();

    renderer = new THREE.WebGPURenderer( { antialias: false, forceWebGL:!WebGpu } );
    await renderer.init();
    renderer.setPixelRatio( Math.max(window.devicePixelRatio, 2.0) );
    renderer.setSize( window.innerWidth, window.innerHeight );
    renderer.setAnimationLoop( animate );
    renderer.toneMapping = THREE.NeutralToneMapping;
    //renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    document.body.appendChild( renderer.domElement );

    const zoom = 1

    camera = new THREE.PerspectiveCamera( 55, window.innerWidth / window.innerHeight, 0.1, 10 );
    camera.position.set(-0.1, 0.122, 0.5 ).multiplyScalar(zoom);
    camera.zoom = zoom

    controls = new OrbitControls( camera, renderer.domElement );
    controls.minDistance = 0.26;
    controls.maxDistance = 1;
    controls.target.set( 0, 0, 0 );
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.update();

    // envmap

    pool = new GNMTexture( renderer )

    const envmap = await pool.loadEnvmap('photo');
    scene.background = envmap;
    scene.environment = envmap;
    scene.backgroundBlurriness = 0.5;
    scene.backgroundIntensity = 0.05;
    scene.environmentIntensity = 0.8;
    scene.environmentRotation.set(0, 100*torad, 0);
    scene.backgroundRotation.set(0, 100*torad, 0);

    dirLight = new THREE.DirectionalLight( 0xFFFFff, 3 );
    dirLight.position.set( 0.4, 0.5, 0.4 );
    dirLight.castShadow = true;
    scene.add( dirLight );
    let shadow = dirLight.shadow;
    shadow.mapSize.width = shadow.mapSize.height = 2048;
    shadow.radius = 6;
    //shadow.normalBias = 0.01;
    shadow.bias = -0.005; // Ajustez très finement
    shadow.intensity = 1;
    let s = 0.5;
    shadow.camera.near = 0.5;
    shadow.camera.far = 1.5;
    shadow.camera.right = shadow.camera.top = s;
    shadow.camera.left = shadow.camera.bottom = - s;



    rimLight = new THREE.DirectionalLight( 0xefa37e , 3.5 );
    rimLight.position.set( 0, 0.2, -1 );
    rimLight.castShadow = true;
    scene.add( rimLight );
    shadow = rimLight.shadow;
    shadow.mapSize.width = shadow.mapSize.height = 2048;
    shadow.radius = 6;
    shadow.bias = - 0.005;
    shadow.intensity = 1;
    shadow.camera.near = 0.5;
    shadow.camera.far = 1.5;
    shadow.camera.right = shadow.camera.top = s;
    shadow.camera.left = shadow.camera.bottom = - s;


    // debug shadow
    /*let h1 = new THREE.CameraHelper( dirLight.shadow.camera )
    let h2 = new THREE.CameraHelper( rimLight.shadow.camera )
    scene.add( h1, h2 );*/

    //scene.add( new THREE.DirectionalLightHelper( dirLight, 0.1) );
    //scene.add( new THREE.DirectionalLightHelper( rimLight, 0.1) );

    // post-processing

    renderPipeline = new THREE.RenderPipeline( renderer );
    renderPipeline.outputColorTransform = false;

    // pre-pass

    const prePass = pass( scene, camera );
    prePass.name = 'Pre-Pass';
    prePass.transparent = false;

    prePass.setMRT( mrt( { output: velocity } ) );

    const prePassDepth = prePass.getTextureNode( 'depth' )//.toInspector( 'Depth', () => prePass.getLinearDepthNode() );
    const prePassVelocity = prePass.getTextureNode( 'output' )//.toInspector( 'Velocity' );


    ///

    const focusPointView = uniform( vec3() );

    const blurSize = uniform( 2 ); // determines the kernel size of the blur
    const blurSpread = uniform( 4 ); // determines how far the blur is spread
    const minDistance = uniform( 1 ); // all positions at or below minDistance will be completely in focus.
    const maxDistance = uniform( 3 ); // all positions at or beyond maxDistance will be completely out of focus.

    // beauty and blur/out-of-focus pass

    const scenePass = pass( scene, camera );

    const scenePassColor = scenePass.getTextureNode();
    const scenePassViewZ = scenePass.getViewZNode();
    const scenePassBlurred = boxBlur( scenePassColor, { size: blurSize, separation: blurSpread } );

    // simple DOF from https://lettier.github.io/3d-game-shaders-for-beginners/depth-of-field.html

    const blur = smoothstep( minDistance, maxDistance, scenePassViewZ.sub( focusPointView.z ).abs() );
    const dofPass = mix( scenePassColor, scenePassBlurred, blur );

    // Create uniform nodes for the static version that can be updated
    
    const staticCenter = uniform( new THREE.Vector2( 0.5, 0.5 ) );
    const staticStrength = uniform( 0.3 );
    const staticScale = uniform( 0.5 );

                

    const outputPass = renderOutput( dofPass );
    const fxaaPass = fxaa( outputPass );

    // With static values (using uniform nodes)
    const caPass = chromaticAberration( outputPass, staticStrength, staticCenter, staticScale );

    renderPipeline.outputNode = caPass;





    // below optimized config is only relevant when using MSAA and also optional.
    // store no multisampled data and only resolve color

    const config = {
        /*storeMultisampledColorBuffer: false,
        storeMultisampledDepthBuffer: false,
        storeMultisampledStencilBuffer: false,
        resolveColorBuffer: true,
        resolveDepthBuffer: false,
        resolveStencilBuffer: false*/
    };

    //const scenePass = pass( scene, camera, config );
    //const scenePassColor = scenePass.getTextureNode( 'output' );
    //const scenePassViewZ = scenePass.getViewZNode();

    //const fogColor = color( 0x4080cc ); // in sRGB color space
    // get fog factor from the scene pass context
    // equivalent to: scene.fog = new THREE.Fog( 0x4080cc, 2.7, 4 );
    //const fogFactor = rangeFogFactor( 0.1, 1 ).context( { getViewZ: () => scenePassViewZ } );

    //const scenePassTM = scenePass.toneMapping( THREE.ACESFilmicToneMapping, 1 );
    //const compose = fogFactor.mix( scenePassTM, fogColor )

    /*bloomPass = bloom( scenePassColor );
    bloomPass.threshold.value = 2.0;
    bloomPass.strength.value = 1;
    bloomPass.radius.value = 0;

    renderPipeline.outputNode = scenePassColor.add( bloomPass );*/

    //renderPipeline.outputColorTransform = true; // no tone mapping will be applied, only the default color space transform
    //renderPipeline.outputNode = compose;


    //

    LoadGNM()

    window.addEventListener( 'resize', onWindowResize );
   //window.addEventListener( 'pointermove', onPointerMove );

}

function onPointerMove( event ) {

    pointer.set( ( event.clientX / window.innerWidth ) * 2 - 1, - ( event.clientY / window.innerHeight ) * 2 + 1 );

    raycaster.setFromCamera( pointer, camera );

    const intersects = raycaster.intersectObject( scene );

    if ( intersects.length > 0 ) {

        const intersect = intersects[ 0 ];
        //console.log(intersect.point)

        //pointerPosition.value.copy( intersect.point );
        //pointerPosition.value.w = 1; // enable

    } else {

        //pointerPosition.value.w = 0; // disable

    }

}

async function switchEnvmap( name ){

    const envmap = await pool.loadEnvmap(name);
    scene.background = envmap;
    scene.environment = envmap;
    /*scene.backgroundBlurriness = 0.5;
    scene.backgroundIntensity = 0.05;
    scene.environmentIntensity = 0.8;*/
    scene.environmentRotation.set(0, 100*torad, 0);
    scene.backgroundRotation.set(0, 100*torad, 0);

}

function extraLight() {

    dirLight.position.set( 1, 1, 1 )
    dirLight.intensity = 0.75
    dirLight.color.setHSL( 0.06, 0.1, 0.8 );

    const directionalLight2 = new THREE.DirectionalLight( 0xffffff, 0.5 );
    directionalLight2.position.set( -1, 1, 1 );
    directionalLight2.position.multiplyScalar(1 );
    scene.add( directionalLight2 );

    directionalLight2.castShadow = true;
    directionalLight2.shadow.mapSize.width = directionalLight2.shadow.mapSize.height = 1024;

    directionalLight2.shadow.radius = 8;
    directionalLight2.shadow.bias = - 0.0005;

    let shadowCam = directionalLight2.shadow.camera, s = 0.5;
    shadowCam.near = 1;
    shadowCam.far = 3;
    shadowCam.right = shadowCam.top = 0.5;
    shadowCam.left = shadowCam.bottom = - 0.5;

    /*directionalLight2.shadowCameraNear = 2;
    directionalLight2.shadowCameraFar = 15;

    var d = 1;
    directionalLight2.shadowCameraLeft = -d;
    directionalLight2.shadowCameraRight = d;
    directionalLight2.shadowCameraTop = d;
    directionalLight2.shadowCameraBottom = -d;*/

    //

    const directionalLight3 = new THREE.DirectionalLight( 0xffffff, 0.53 );
    directionalLight3.position.set( 1, -0.5, -1 );
    directionalLight3.position.multiplyScalar( 2 );
    scene.add( directionalLight3 );

    directionalLight3.castShadow = true;
    directionalLight2.shadow.radius = 8;
    directionalLight2.shadow.bias = - 0.0005;

    directionalLight3.shadow.mapSize.width = directionalLight3.shadow.mapSize.height = 1024;

    shadowCam = directionalLight3.shadow.camera, s = 0.5;
    shadowCam.near = 1;
    shadowCam.far = 4;
    shadowCam.right = shadowCam.top = 0.5;
    shadowCam.left = shadowCam.bottom = -0.5;


    //

    
    directionalLight2.color.setHSL( 0, 0.1, 1 );

    scene.add(  new THREE.CameraHelper(directionalLight2.shadow.camera) );
    scene.add(  new THREE.CameraHelper(directionalLight3.shadow.camera) );
    scene.add(  new THREE.CameraHelper(dirLight.shadow.camera) );


    const hemiLight = new THREE.HemisphereLight( 0xffffff, 0xffffff, 0.5 );
    hemiLight.color.setHSL( 0.6, 0.75, 1 );
    hemiLight.groundColor.setHSL( 0.095, 0.5, 1 );
    hemiLight.position.set( 0, 1, 0 );
    scene.add( hemiLight );


}

function onWindowResize() {

    const width = window.innerWidth;
    const height = window.innerHeight;

    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize( width, height );

}

function animate() {

    timer.update();
    controls.update();
    if(head) head.update(timer.getDelta())
    
    if(renderPipeline) renderPipeline.render();
    else renderer.render( scene, camera );

}

function setLoadingProgress(fraction, label) {

    const bar = document.getElementById('barIn');
    const text = document.getElementById('text');
    if (bar) bar.style.width = `${Math.round(fraction * 100)}%`;
    if (label && text) text.textContent = label;

}

async function LoadGNM (){

    const url = useOpenXR ? headModelOpenxrUrl : headModelUrl

    const labelsUrl = url.includes('openxr')
    ? './assets/gnm_openxr_labels.json'
    : './assets/gnm_head_labels.json';

    let modelProgress = 0, samplerProgress = 0;
    const report = () => setLoadingProgress( modelProgress * 0.92 + samplerProgress * 0.08, 'GNM model data…' );

    const texture = await pool.loadTexture();

    const [model, samplers] = await Promise.all([
        GNMHeadModel.load( url, (progress) => { modelProgress = progress; report(); }, labelsUrl ),
        GNMSamplers.load( samplersUrl, (progress) => { samplerProgress = progress; report(); } ),
    ]);

    document.getElementById('bar')?.remove();
    document.getElementById('text')?.remove();

    initModel ( model, samplers )

}

async function initModel (model, samplers){

    head = new GNMScene( model, samplers, scene, camera, renderer, pool, dirLight );
    head.skinTextureUrls = skinTextureUrls;
    head.uvSidecarUrls = uvSidecarUrls;
    //head.skinPoseUrls = skinPoseUrls;
    await head.ensureUvs()

    head.init()
    scene.add( head )

    const faceFitter = new GNMFaceFitter(model, head);
    head.faceFitter = faceFitter;

    let faceControl = new GNMControls( model, samplers, head, faceFitter );
    faceControl.attach()

    initUI( renderer, scene, head, dirLight, rimLight, switchEnvmap )

}

class App {

    init(s) { init(s); }

}

export default App;