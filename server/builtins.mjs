// CompletionItemKind / SymbolKind numeric constants from LSP 3.17
export const CompletionItemKind = {
  Text: 1,
  Method: 2,
  Function: 3,
  Constructor: 4,
  Field: 5,
  Variable: 6,
  Class: 7,
  Interface: 8,
  Module: 9,
  Property: 10,
  Keyword: 14,
  Snippet: 15,
  File: 17,
  Folder: 19,
  Constant: 21,
  Struct: 22,
  TypeParameter: 25,
};

export const SymbolKind = {
  Module: 2,
  Namespace: 3,
  Class: 5,
  Property: 7,
  Field: 8,
  Function: 12,
  Variable: 13,
  Constant: 14,
  Struct: 23,
};

export const InsertTextFormat = {
  PlainText: 1,
  Snippet: 2,
};

export const DocumentHighlightKind = {
  Text: 1,
  Read: 2,
  Write: 3,
};

export const DiagnosticSeverity = {
  Error: 1,
  Warning: 2,
  Information: 3,
  Hint: 4,
};

export const HLSL_TYPES = [
  ["void", "No return value"],
  ["bool", "Boolean scalar"],
  ["bool2", "2-component boolean vector"],
  ["bool3", "3-component boolean vector"],
  ["bool4", "4-component boolean vector"],
  ["int", "32-bit signed integer"],
  ["int2", "2-component signed integer vector"],
  ["int3", "3-component signed integer vector"],
  ["int4", "4-component signed integer vector"],
  ["uint", "32-bit unsigned integer"],
  ["uint2", "2-component unsigned integer vector"],
  ["uint3", "3-component unsigned integer vector"],
  ["uint4", "4-component unsigned integer vector"],
  ["half", "16-bit floating-point scalar"],
  ["half2", "2-component half vector"],
  ["half3", "3-component half vector"],
  ["half4", "4-component half vector"],
  ["half2x2", "2x2 half matrix"],
  ["half3x3", "3x3 half matrix"],
  ["half4x4", "4x4 half matrix"],
  ["float", "32-bit floating-point scalar"],
  ["float2", "2-component float vector"],
  ["float3", "3-component float vector"],
  ["float4", "4-component float vector"],
  ["float2x2", "2x2 float matrix"],
  ["float3x3", "3x3 float matrix"],
  ["float4x4", "4x4 float matrix"],
  ["min16float", "Minimum 16-bit float"],
  ["min16float2", "2-component min16float vector"],
  ["min16float3", "3-component min16float vector"],
  ["min16float4", "4-component min16float vector"],
  ["real", "Unity SRP precision-adaptive scalar (half on mobile, float on desktop)"],
  ["real2", "Unity SRP 2-component precision-adaptive vector"],
  ["real3", "Unity SRP 3-component precision-adaptive vector"],
  ["real4", "Unity SRP 4-component precision-adaptive vector"],
  ["real2x2", "Unity SRP 2x2 precision-adaptive matrix"],
  ["real3x3", "Unity SRP 3x3 precision-adaptive matrix"],
  ["real4x4", "Unity SRP 4x4 precision-adaptive matrix"],
  ["MaterialFloat", "UE material precision scalar alias"],
  ["MaterialFloat2", "UE material 2-component vector alias"],
  ["MaterialFloat3", "UE material 3-component vector alias"],
  ["MaterialFloat4", "UE material 4-component vector alias"],
  ["double", "64-bit floating-point scalar"],
  ["Texture2D", "2D texture resource"],
  ["Texture2DArray", "2D texture array resource"],
  ["Texture3D", "3D volume texture resource"],
  ["TextureCube", "Cubemap texture resource"],
  ["Texture2DMS", "Multisampled 2D texture resource"],
  ["RWTexture2D", "Unordered-access 2D texture"],
  ["RWTexture3D", "Unordered-access 3D texture"],
  ["SamplerState", "Texture sampler state"],
  ["SamplerComparisonState", "Comparison sampler state for shadow maps"],
  ["StructuredBuffer", "Read-only structured buffer"],
  ["RWStructuredBuffer", "Read-write structured buffer"],
  ["ByteAddressBuffer", "Read-only raw byte buffer"],
  ["RWByteAddressBuffer", "Read-write raw byte buffer"],
  ["Buffer", "Typed read-only buffer"],
  ["RWBuffer", "Typed read-write buffer"],
  ["ConstantBuffer", "Templated constant buffer"],
  ["cbuffer", "Constant buffer declaration block"],
  ["tbuffer", "Texture buffer declaration block"],
];

export const HLSL_KEYWORDS = [
  "if", "else", "for", "while", "do", "switch", "case", "default",
  "break", "continue", "return", "discard", "struct", "const", "static",
  "uniform", "extern", "volatile", "in", "out", "inout", "groupshared",
  "register", "packoffset", "precise", "noperspective", "linear",
  "centroid", "nointerpolation", "sample", "row_major", "column_major",
  "inline", "true", "false",
];

export const HLSL_INTRINSICS = [
  ["mul", "mul(x, y)", "Multiplies x and y using matrix math."],
  ["lerp", "lerp(x, y, s)", "Performs linear interpolation: x + s * (y - x)."],
  ["saturate", "saturate(x)", "Clamps x to the range [0, 1]."],
  ["clamp", "clamp(x, min, max)", "Clamps x to the range [min, max]."],
  ["smoothstep", "smoothstep(min, max, x)", "Returns smooth Hermite interpolation between 0 and 1."],
  ["step", "step(y, x)", "Returns (x >= y) ? 1 : 0."],
  ["dot", "dot(x, y)", "Returns the dot product of two vectors."],
  ["cross", "cross(x, y)", "Returns the cross product of two 3D vectors."],
  ["normalize", "normalize(x)", "Returns a normalized unit vector."],
  ["length", "length(x)", "Returns the Euclidean length of vector x."],
  ["distance", "distance(x, y)", "Returns the distance between two points."],
  ["reflect", "reflect(i, n)", "Returns the reflection vector for incident i and normal n."],
  ["refract", "refract(i, n, eta)", "Returns the refraction vector."],
  ["pow", "pow(x, y)", "Returns x raised to the power of y."],
  ["exp", "exp(x)", "Returns the base-e exponential of x."],
  ["exp2", "exp2(x)", "Returns the base-2 exponential of x."],
  ["log", "log(x)", "Returns the natural logarithm of x."],
  ["log2", "log2(x)", "Returns the base-2 logarithm of x."],
  ["sqrt", "sqrt(x)", "Returns the square root of x."],
  ["rsqrt", "rsqrt(x)", "Returns the reciprocal square root 1 / sqrt(x)."],
  ["rcp", "rcp(x)", "Calculates a fast approximate reciprocal 1 / x."],
  ["mad", "mad(mvalue, avalue, bvalue)", "Performs fused multiply-add: mvalue * avalue + bvalue."],
  ["abs", "abs(x)", "Returns the absolute value of x."],
  ["sign", "sign(x)", "Returns the sign of x (-1, 0, or 1)."],
  ["floor", "floor(x)", "Returns the largest integer <= x."],
  ["ceil", "ceil(x)", "Returns the smallest integer >= x."],
  ["round", "round(x)", "Rounds x to the nearest integer."],
  ["trunc", "trunc(x)", "Removes the fractional part of x."],
  ["frac", "frac(x)", "Returns the fractional part of x."],
  ["fmod", "fmod(x, y)", "Returns the floating-point remainder of x / y."],
  ["min", "min(x, y)", "Selects the lesser of x and y."],
  ["max", "max(x, y)", "Selects the greater of x and y."],
  ["sin", "sin(x)", "Returns the sine of x (radians)."],
  ["cos", "cos(x)", "Returns the cosine of x (radians)."],
  ["tan", "tan(x)", "Returns the tangent of x (radians)."],
  ["asin", "asin(x)", "Returns the arcsine of x."],
  ["acos", "acos(x)", "Returns the arccosine of x."],
  ["atan", "atan(x)", "Returns the arctangent of x."],
  ["atan2", "atan2(y, x)", "Returns the arctangent of y / x."],
  ["sincos", "sincos(x, out s, out c)", "Computes sine and cosine of x."],
  ["ddx", "ddx(x)", "Partial derivative of x with respect to screen-space x."],
  ["ddy", "ddy(x)", "Partial derivative of x with respect to screen-space y."],
  ["ddx_fine", "ddx_fine(x)", "High-precision partial derivative wrt screen-space x."],
  ["ddy_fine", "ddy_fine(x)", "High-precision partial derivative wrt screen-space y."],
  ["fwidth", "fwidth(x)", "Returns abs(ddx(x)) + abs(ddy(x))."],
  ["clip", "clip(x)", "Discards the current pixel if any component of x < 0."],
  ["all", "all(x)", "True if all components of x are non-zero."],
  ["any", "any(x)", "True if any component of x is non-zero."],
  ["isnan", "isnan(x)", "True if x is NaN."],
  ["isinf", "isinf(x)", "True if x is infinite."],
  ["asfloat", "asfloat(x)", "Reinterprets bits as float."],
  ["asint", "asint(x)", "Reinterprets bits as int."],
  ["asuint", "asuint(x)", "Reinterprets bits as uint."],
  ["transpose", "transpose(m)", "Transposes matrix m."],
  ["determinant", "determinant(m)", "Returns determinant of square matrix m."],
  ["InterlockedAdd", "InterlockedAdd(dest, value, out original_value)", "Atomic integer addition."],
  ["InterlockedMin", "InterlockedMin(dest, value, out original_value)", "Atomic minimum."],
  ["InterlockedMax", "InterlockedMax(dest, value, out original_value)", "Atomic maximum."],
  ["GroupMemoryBarrierWithGroupSync", "GroupMemoryBarrierWithGroupSync()", "Syncs group-shared memory across thread group."],
  ["AllMemoryBarrierWithGroupSync", "AllMemoryBarrierWithGroupSync()", "Syncs all memory across thread group."],
  ["DeviceMemoryBarrierWithGroupSync", "DeviceMemoryBarrierWithGroupSync()", "Syncs device memory across thread group."],
];

export const HLSL_SEMANTICS = [
  ["POSITION", "Vertex input position"],
  ["SV_POSITION", "Clip-space vertex position / pixel screen position"],
  ["NORMAL", "Vertex normal vector"],
  ["TANGENT", "Vertex tangent vector"],
  ["COLOR", "Vertex color"],
  ["COLOR0", "Vertex color channel 0"],
  ["TEXCOORD0", "Texture coordinate set 0"],
  ["TEXCOORD1", "Texture coordinate set 1"],
  ["TEXCOORD2", "Texture coordinate set 2"],
  ["TEXCOORD3", "Texture coordinate set 3"],
  ["TEXCOORD4", "Texture coordinate set 4"],
  ["TEXCOORD5", "Texture coordinate set 5"],
  ["TEXCOORD6", "Texture coordinate set 6"],
  ["TEXCOORD7", "Texture coordinate set 7"],
  ["SV_Target", "Pixel shader color output target 0"],
  ["SV_Target0", "Pixel shader color output target 0"],
  ["SV_Target1", "Pixel shader color output target 1"],
  ["SV_Target2", "Pixel shader color output target 2"],
  ["SV_Target3", "Pixel shader color output target 3"],
  ["SV_Depth", "Pixel shader depth output"],
  ["SV_DispatchThreadID", "Global compute dispatch thread ID"],
  ["SV_GroupThreadID", "Thread ID within thread group"],
  ["SV_GroupID", "Thread group ID within dispatch"],
  ["SV_GroupIndex", "Flattened thread index within group"],
  ["SV_VertexID", "System-generated vertex index"],
  ["SV_InstanceID", "System-generated instance index"],
  ["SV_IsFrontFace", "Indicates whether primitive is front-facing"],
  ["SV_PrimitiveID", "System-generated primitive index"],
  ["SV_Coverage", "Sample coverage mask"],
];

export const ENGINE_MACROS = [
  // Unity SRP / URP / Built-in / PostProcessing
  ["TEXTURE2D", "TEXTURE2D(textureName)", "Unity SRP macro: declares a 2D texture."],
  ["TEXTURE2D_SAMPLER2D", "TEXTURE2D_SAMPLER2D(textureName, samplerName)", "Unity PostProcessing/SRP macro: declares a 2D texture and sampler pair."],
  ["TEXTURE2D_X", "TEXTURE2D_X(textureName)", "Unity XR/SRP macro: declares a stereo-aware 2D texture."],
  ["TEXTURE2D_PARAM", "TEXTURE2D_PARAM(textureName, samplerName)", "Unity SRP macro: passes a 2D texture and sampler pair as function parameters."],
  ["TEXTURE2D_ARGS", "TEXTURE2D_ARGS(textureName, samplerName)", "Unity SRP macro: passes a 2D texture and sampler pair as call arguments."],
  ["TEXTURECUBE", "TEXTURECUBE(textureName)", "Unity SRP macro: declares a cubemap texture."],
  ["TEXTURE3D", "TEXTURE3D(textureName)", "Unity SRP macro: declares a 3D volume texture."],
  ["TEXTURE2D_ARRAY", "TEXTURE2D_ARRAY(textureName)", "Unity SRP macro: declares a 2D texture array."],
  ["SAMPLER", "SAMPLER(samplerName)", "Unity SRP macro: declares a sampler state."],
  ["SAMPLER_CMP", "SAMPLER_CMP(samplerName)", "Unity SRP macro: declares a comparison sampler state."],
  ["SAMPLE_TEXTURE2D", "SAMPLE_TEXTURE2D(textureName, samplerName, coord2)", "Unity SRP macro: samples a 2D texture."],
  ["SAMPLE_TEXTURE2D_X", "SAMPLE_TEXTURE2D_X(textureName, samplerName, coord2)", "Unity XR/SRP macro: samples a stereo-aware 2D texture."],
  ["SAMPLE_TEXTURE2D_LOD", "SAMPLE_TEXTURE2D_LOD(textureName, samplerName, coord2, lod)", "Unity SRP macro: samples a 2D texture at explicit mip level."],
  ["SAMPLE_TEXTURE2D_BIAS", "SAMPLE_TEXTURE2D_BIAS(textureName, samplerName, coord2, bias)", "Unity SRP macro: samples a 2D texture with mip bias."],
  ["SAMPLE_TEXTURECUBE", "SAMPLE_TEXTURECUBE(textureName, samplerName, coord3)", "Unity SRP macro: samples a cubemap texture."],
  ["SAMPLE_TEXTURECUBE_LOD", "SAMPLE_TEXTURECUBE_LOD(textureName, samplerName, coord3, lod)", "Unity SRP macro: samples a cubemap texture at explicit mip level."],
  ["TRANSFORM_TEX", "TRANSFORM_TEX(tex, name)", "Unity macro: applies _ST tiling and offset to UVs."],
  ["CBUFFER_START", "CBUFFER_START(name)", "Unity SRP macro: begins a constant buffer (SRP Batcher compatible)."],
  ["CBUFFER_END", "CBUFFER_END", "Unity SRP macro: ends a constant buffer."],
  ["UNITY_MATRIX_MVP", "UNITY_MATRIX_MVP", "Unity built-in model-view-projection matrix."],
  ["UNITY_INITIALIZE_OUTPUT", "UNITY_INITIALIZE_OUTPUT(type, name)", "Unity macro: zero-initializes a struct variable."],
  ["UNITY_VERTEX_INPUT_INSTANCE_ID", "UNITY_VERTEX_INPUT_INSTANCE_ID", "Unity instancing macro: adds instanceID field to vertex input struct."],
  ["UNITY_SETUP_INSTANCE_ID", "UNITY_SETUP_INSTANCE_ID(input)", "Unity instancing macro: initializes instancing ID in shader stage."],
  ["UNITY_TRANSFER_INSTANCE_ID", "UNITY_TRANSFER_INSTANCE_ID(input, output)", "Unity instancing macro: copies instance ID from vertex input to output."],
  ["UNITY_VERTEX_OUTPUT_STEREO", "UNITY_VERTEX_OUTPUT_STEREO", "Unity XR macro: adds stereo target eye index field to interpolators."],
  ["TransformObjectToHClip", "TransformObjectToHClip(float3 positionOS)", "Unity SRP helper: transforms object-space position to clip space."],
  ["TransformObjectToWorld", "TransformObjectToWorld(float3 positionOS)", "Unity SRP helper: transforms object-space position to world space."],
  ["TransformObjectToWorldNormal", "TransformObjectToWorldNormal(float3 normalOS)", "Unity SRP helper: transforms object-space normal to normalized world space."],
  ["TransformWorldToHClip", "TransformWorldToHClip(float3 positionWS)", "Unity SRP helper: transforms world-space position to clip space."],
  ["UnityObjectToClipPos", "UnityObjectToClipPos(float3 pos)", "Unity Built-in helper: transforms object-space position to clip space."],
  // Unreal Engine
  ["BRANCH", "BRANCH", "UE attribute macro: prefer dynamic branching."],
  ["FLATTEN", "FLATTEN", "UE attribute macro: prefer predication/flattening."],
  ["UNROLL", "UNROLL", "UE attribute macro: unroll loop."],
  ["LOOP", "LOOP", "UE attribute macro: keep loop instruction."],
  ["EARLYDEPTHSTENCIL", "EARLYDEPTHSTENCIL", "UE/HLSL attribute: force early depth/stencil test."],
  ["SHADER_PARAMETER", "SHADER_PARAMETER(type, name)", "UE shader parameter macro."],
  ["BEGIN_SHADER_PARAMETER_STRUCT", "BEGIN_SHADER_PARAMETER_STRUCT(Name, ...)", "UE macro: begins shader parameter struct."],
  ["END_SHADER_PARAMETER_STRUCT", "END_SHADER_PARAMETER_STRUCT()", "UE macro: ends shader parameter struct."],
  ["Texture2DSample", "Texture2DSample(Tex, Sampler, UV)", "UE helper: samples a 2D texture with sampler."],
  ["Texture2DSampleLevel", "Texture2DSampleLevel(Tex, Sampler, UV, Mip)", "UE helper: samples a 2D texture at explicit mip level."],
];

export const SHADERLAB_STATE_VALUES = {
  Cull: [
    ["Back", "Cull back-facing polygons (default)"],
    ["Front", "Cull front-facing polygons"],
    ["Off", "Disable face culling (double-sided)"],
  ],
  ZWrite: [
    ["On", "Write fragment depth to depth buffer (default)"],
    ["Off", "Do not write to depth buffer (typical for transparent shaders)"],
  ],
  ZTest: [
    ["LEqual", "Pass if depth <= buffer (default)"],
    ["Less", "Pass if depth < buffer"],
    ["Equal", "Pass if depth == buffer"],
    ["GEqual", "Pass if depth >= buffer"],
    ["Greater", "Pass if depth > buffer"],
    ["NotEqual", "Pass if depth != buffer"],
    ["Always", "Always pass depth test"],
  ],
  Blend: [
    ["Off", "Disable alpha blending"],
    ["SrcAlpha OneMinusSrcAlpha", "Traditional alpha transparency"],
    ["One OneMinusSrcAlpha", "Premultiplied alpha blending"],
    ["One One", "Additive blending"],
    ["OneMinusDstColor One", "Soft additive blending"],
    ["DstColor Zero", "Multiplicative blending"],
    ["DstColor SrcColor", "2x multiplicative blending"],
  ],
  BlendOp: [
    ["Add", "Add source and destination (default)"],
    ["Sub", "Subtract destination from source"],
    ["RevSub", "Subtract source from destination"],
    ["Min", "Minimum of source and destination"],
    ["Max", "Maximum of source and destination"],
  ],
  ColorMask: [
    ["RGBA", "Write all color channels"],
    ["RGB", "Write RGB channels only"],
    ["0", "Disable color buffer writes (depth/stencil only)"],
  ],
  AlphaToMask: [
    ["On", "Enable alpha-to-coverage"],
    ["Off", "Disable alpha-to-coverage"],
  ],
};

export const RESOURCE_METHODS = {
  Texture2D: [
    ["Sample", "Sample(SamplerState s, float2 location)", "Samples the texture using a sampler state."],
    ["SampleLevel", "SampleLevel(SamplerState s, float2 location, float lod)", "Samples the texture at an explicit mipmap level."],
    ["SampleBias", "SampleBias(SamplerState s, float2 location, float bias)", "Samples the texture with a mipmap bias."],
    ["SampleGrad", "SampleGrad(SamplerState s, float2 location, float2 ddx, float2 ddy)", "Samples the texture using explicit screen-space derivatives."],
    ["SampleCmp", "SampleCmp(SamplerComparisonState s, float2 location, float compareValue)", "Samples and compares against a reference value."],
    ["SampleCmpLevelZero", "SampleCmpLevelZero(SamplerComparisonState s, float2 location, float compareValue)", "Samples mip 0 and compares against a reference value."],
    ["Load", "Load(int3 location)", "Reads texel data without filtering (x, y, mip)."],
    ["Gather", "Gather(SamplerState s, float2 location)", "Gathers the 4 red-channel texels used in bilinear filtering."],
    ["GetDimensions", "GetDimensions(out uint width, out uint height)", "Gets texture dimensions."],
  ],
  Texture2DArray: [
    ["Sample", "Sample(SamplerState s, float3 location)", "Samples the 2D texture array (u, v, slice)."],
    ["SampleLevel", "SampleLevel(SamplerState s, float3 location, float lod)", "Samples the 2D texture array at an explicit mip level."],
    ["Load", "Load(int4 location)", "Reads texel data without filtering (x, y, slice, mip)."],
    ["GetDimensions", "GetDimensions(out uint width, out uint height, out uint elements)", "Gets texture array dimensions."],
  ],
  Texture3D: [
    ["Sample", "Sample(SamplerState s, float3 location)", "Samples the 3D volume texture."],
    ["SampleLevel", "SampleLevel(SamplerState s, float3 location, float lod)", "Samples the 3D volume texture at an explicit mip level."],
    ["Load", "Load(int4 location)", "Reads voxel data without filtering (x, y, z, mip)."],
    ["GetDimensions", "GetDimensions(out uint width, out uint height, out uint depth)", "Gets 3D texture dimensions."],
  ],
  TextureCube: [
    ["Sample", "Sample(SamplerState s, float3 location)", "Samples the cubemap using a 3D direction vector."],
    ["SampleLevel", "SampleLevel(SamplerState s, float3 location, float lod)", "Samples the cubemap at an explicit mip level."],
    ["GetDimensions", "GetDimensions(out uint width, out uint height)", "Gets cubemap face dimensions."],
  ],
  Texture2DMS: [
    ["Load", "Load(int2 location, int sampleIndex)", "Reads a specific MSAA sample without filtering."],
    ["GetDimensions", "GetDimensions(out uint width, out uint height, out uint numberOfSamples)", "Gets MSAA texture dimensions and sample count."],
  ],
  RWTexture2D: [
    ["GetDimensions", "GetDimensions(out uint width, out uint height)", "Gets RWTexture2D dimensions."],
  ],
  RWTexture3D: [
    ["GetDimensions", "GetDimensions(out uint width, out uint height, out uint depth)", "Gets RWTexture3D dimensions."],
  ],
  StructuredBuffer: [
    ["Load", "Load(int location)", "Loads an element at the specified index."],
    ["GetDimensions", "GetDimensions(out uint numStructs, out uint stride)", "Gets element count and byte stride."],
  ],
  RWStructuredBuffer: [
    ["Load", "Load(int location)", "Loads an element at the specified index."],
    ["GetDimensions", "GetDimensions(out uint numStructs, out uint stride)", "Gets element count and byte stride."],
    ["IncrementCounter", "IncrementCounter()", "Atomically increments the hidden counter."],
    ["DecrementCounter", "DecrementCounter()", "Atomically decrements the hidden counter."],
  ],
  ByteAddressBuffer: [
    ["Load", "Load(uint address)", "Loads a 32-bit uint at byte offset."],
    ["Load2", "Load2(uint address)", "Loads a uint2 at byte offset."],
    ["Load3", "Load3(uint address)", "Loads a uint3 at byte offset."],
    ["Load4", "Load4(uint address)", "Loads a uint4 at byte offset."],
    ["GetDimensions", "GetDimensions(out uint dim)", "Gets buffer size in bytes."],
  ],
  RWByteAddressBuffer: [
    ["Load", "Load(uint address)", "Loads a 32-bit uint at byte offset."],
    ["Store", "Store(uint address, uint value)", "Stores a 32-bit uint at byte offset."],
    ["Store2", "Store2(uint address, uint2 value)", "Stores a uint2 at byte offset."],
    ["Store3", "Store3(uint address, uint3 value)", "Stores a uint3 at byte offset."],
    ["Store4", "Store4(uint address, uint4 value)", "Stores a uint4 at byte offset."],
    ["InterlockedAdd", "InterlockedAdd(uint dest, uint value, out uint original_value)", "Atomic add at byte address."],
    ["GetDimensions", "GetDimensions(out uint dim)", "Gets buffer size in bytes."],
  ],
};

export const SHADERLAB_KEYWORDS = [
  ["Shader", "Declares a Unity ShaderLab shader."],
  ["Properties", "Defines material inspector properties."],
  ["SubShader", "Defines a rendering sub-shader."],
  ["Pass", "Defines a single render pass."],
  ["Tags", "Specifies key-value tags for SubShader or Pass."],
  ["LOD", "Level-of-detail threshold for SubShader."],
  ["FallBack", "Fallback shader name."],
  ["CustomEditor", "Custom MaterialEditor / ShaderGUI class."],
  ["UsePass", "Reuses a named pass from another shader."],
  ["GrabPass", "Captures current screen into a texture."],
  ["Name", "Assigns a name to a Pass."],
  ["HLSLPROGRAM", "Starts an embedded HLSL shader block."],
  ["ENDHLSL", "Ends an embedded HLSL block."],
  ["HLSLINCLUDE", "Starts a shared HLSL include block in SubShader."],
  ["CGPROGRAM", "Starts an embedded Cg/HLSL shader block."],
  ["ENDCG", "Ends an embedded Cg block."],
  ["CGINCLUDE", "Starts a shared Cg include block in SubShader."],
  ["Blend", "Configures blending factors."],
  ["BlendOp", "Configures blending operation."],
  ["ZWrite", "Controls depth buffer writing (On / Off)."],
  ["ZTest", "Configures depth test comparison function."],
  ["Cull", "Configures face culling (Back / Front / Off)."],
  ["ColorMask", "Controls which color channels are written."],
  ["Stencil", "Configures stencil buffer test and operations."],
  ["Offset", "Sets depth bias factor and units."],
  ["AlphaToMask", "Alpha-to-coverage mode."],
  ["Color", "ShaderLab Color property type."],
  ["Range", "ShaderLab Range(min, max) float property type."],
  ["Float", "ShaderLab Float property type."],
  ["Int", "ShaderLab Integer property type."],
  ["Vector", "ShaderLab Vector property type."],
  ["Cube", "ShaderLab Cubemap property type."],
  ["3D", "ShaderLab 3D texture property type."],
  ["2DArray", "ShaderLab 2D texture array property type."],
];

export const PRAGMA_DIRECTIVES = [
  ["vertex", "vertex <name>", "Sets the vertex shader entry point."],
  ["fragment", "fragment <name>", "Sets the fragment/pixel shader entry point."],
  ["geometry", "geometry <name>", "Sets the geometry shader entry point."],
  ["hull", "hull <name>", "Sets the hull shader entry point."],
  ["domain", "domain <name>", "Sets the domain shader entry point."],
  ["kernel", "kernel <name>", "Declares a compute shader kernel entry point."],
  ["target", "target <model>", "Sets shader target level (e.g. 3.5, 4.5)."],
  ["require", "require <feature>", "Requires GPU feature support."],
  ["multi_compile", "multi_compile _ KEYWORD", "Declares global shader keyword variants."],
  ["multi_compile_local", "multi_compile_local _ KEYWORD", "Declares local shader keyword variants."],
  ["shader_feature", "shader_feature _ KEYWORD", "Declares global stripped shader feature variants."],
  ["shader_feature_local", "shader_feature_local _ KEYWORD", "Declares local stripped shader feature variants."],
  ["multi_compile_fog", "multi_compile_fog", "Adds fog keyword variants."],
  ["multi_compile_instancing", "multi_compile_instancing", "Adds GPU instancing keyword variants."],
  ["skip_variants", "skip_variants <keywords>", "Skips specified keyword variants."],
  ["only_renderers", "only_renderers <apis>", "Compiles only for specified graphics APIs."],
  ["exclude_renderers", "exclude_renderers <apis>", "Excludes specified graphics APIs."],
];

export const BUILTIN_HOVER_MAP = new Map();
export const BUILTIN_SIGNATURES = new Map();
export const BUILTIN_NAMES = new Set();

function parseSignatureParams(sig) {
  const lp = sig.indexOf("(");
  const rp = sig.lastIndexOf(")");
  if (lp === -1 || rp <= lp) return null;
  const inner = sig.slice(lp + 1, rp).trim();
  if (!inner) return [];
  return inner.split(",").map((p) => p.trim()).filter(Boolean);
}

for (const [name, desc] of HLSL_TYPES) {
  BUILTIN_HOVER_MAP.set(name, `\`\`\`hlsl\n${name}\n\`\`\`\n\n${desc}`);
  BUILTIN_NAMES.add(name);
}
for (const kw of HLSL_KEYWORDS) {
  BUILTIN_NAMES.add(kw);
}
for (const [name, sig, desc] of HLSL_INTRINSICS) {
  BUILTIN_HOVER_MAP.set(name, `\`\`\`hlsl\n${sig}\n\`\`\`\n\n${desc}`);
  BUILTIN_NAMES.add(name);
  const params = parseSignatureParams(sig);
  if (params !== null) {
    BUILTIN_SIGNATURES.set(name, { label: sig, params, documentation: desc });
  }
}
for (const [name, desc] of HLSL_SEMANTICS) {
  BUILTIN_HOVER_MAP.set(name, `**HLSL Semantic**: \`${name}\`\n\n${desc}`);
  BUILTIN_NAMES.add(name);
}
for (const [name, sig, desc] of ENGINE_MACROS) {
  BUILTIN_HOVER_MAP.set(name, `\`\`\`hlsl\n${sig}\n\`\`\`\n\n${desc}`);
  const params = parseSignatureParams(sig);
  if (params !== null) {
    BUILTIN_SIGNATURES.set(name, { label: sig, params, documentation: desc });
  }
}
for (const [name, desc] of SHADERLAB_KEYWORDS) {
  BUILTIN_HOVER_MAP.set(name, `**ShaderLab**: \`${name}\`\n\n${desc}`);
  BUILTIN_NAMES.add(name);
}
