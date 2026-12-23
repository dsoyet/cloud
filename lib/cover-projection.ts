import { CreateSphereVertexData } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Matrix } from '@babylonjs/core/Maths/math.vector';
import { legacyPlayback } from './playback';

function createProjector() {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    depth: false,
    antialias: true,
  });
  if (!gl) throw Error('WebGL2 不可用');
  const program = gl.createProgram()!;
  function attach(type: number, source: string) {
    const shader = gl!.createShader(type)!;
    gl!.shaderSource(shader, source);
    gl!.compileShader(shader);
    gl!.attachShader(program, shader);
    gl!.deleteShader(shader);
  }
  attach(
    gl.VERTEX_SHADER,
    `#version 300 es
 layout(location=0) in vec3 position;
 layout(location=1) in vec2 uv;
 uniform mat4 transform;
 out vec2 eye;
 void main(){
   gl_Position=transform*vec4(position,1.);
   eye=vec2(uv.x*.5,1.-uv.y);
 }`,
  );
  attach(
    gl.FRAGMENT_SHADER,
    `#version 300 es
 precision highp float;
 in vec2 eye;
 uniform sampler2D frame;
 out vec4 color;
 void main(){color=texture(frame,eye);}`,
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw Error(error ?? 'VR 封面着色器不可用');
  }
  gl.useProgram(program);
  // Same hemisphere, left-handed +Z camera and texture orientation as scene.ts.
  const mesh = CreateSphereVertexData({
    diameter: 10000,
    segments: 64,
    arc: 0.5,
  });
  const indices = new Uint16Array(mesh.indices!);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  for (const [index, data] of [mesh.positions!, mesh.uvs!].entries()) {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, index === 0 ? 3 : 2, gl.FLOAT, false, 0, 0);
  }
  const transform = Matrix.RotationY(Math.PI).multiply(
    Matrix.PerspectiveFovLH(
      legacyPlayback.fov,
      16 / 9,
      legacyPlayback.minZ,
      10000,
    ),
  );
  gl.uniformMatrix4fv(
    gl.getUniformLocation(program, 'transform'),
    false,
    transform.toArray(),
  );
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const target = gl.TEXTURE_2D;
  let idle: number;
  return {
    lost: () => gl.isContextLost(),
    dispose() {
      clearTimeout(idle);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
    draw(frame: VideoFrame) {
      clearTimeout(idle);
      const width = Math.floor(frame.displayWidth / 2);
      const height = Math.round((width * 9) / 16);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      const texture = gl.createTexture();
      try {
        gl.bindTexture(target, texture);
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texImage2D(target, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
        if (gl.getError() !== gl.NO_ERROR || gl.isContextLost())
          throw Error('VR 封面投影失败');
        return canvas;
      } finally {
        gl.deleteTexture(texture);
        // Keep the small static mesh and program, release the large drawing buffer after a burst.
        idle = window.setTimeout(() => {
          canvas.width = canvas.height = 1;
        }, 1000);
      }
    },
  };
}
let projector: ReturnType<typeof createProjector> | undefined;
window.addEventListener('pagehide', () => {
  projector?.dispose();
  projector = undefined;
});
// Consume synchronously inside the ScanEngine callback, before another job can draw.
export function projectLeftEye(frame: VideoFrame) {
  if (!projector || projector.lost()) projector = createProjector();
  return projector.draw(frame);
}
