(comment) @comment

(string_literal) @string
(system_lib_string) @string
(number_literal) @number
(true) @boolean
(false) @boolean

(primitive_type) @type.builtin
(type_identifier) @type
(field_identifier) @property

[
  "#include"
  "#define"
  "#if"
  "#ifdef"
  "#ifndef"
  "#elif"
  "#else"
  "#endif"
] @keyword.directive
(preproc_directive) @keyword.directive

[
  "if"
  "else"
  "for"
  "while"
  "do"
  "switch"
  "case"
  "default"
  "break"
  "continue"
  "return"
  "struct"
  "const"
  "static"
  "extern"
  "discard"
  "cbuffer"
  "in"
  "out"
  "inout"
] @keyword

(qualifiers) @keyword

(cbuffer_specifier
  name: (_) @type)

(semantics
  (identifier) @attribute)

(hlsl_attribute
  (identifier) @attribute)

(hlsl_attribute
  (call_expression
    function: (identifier) @attribute))

((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]{2,}$"))

((identifier) @keyword
  (#any-of? @keyword
    "tbuffer"
    "register"
    "packoffset"
    "export"
    "inline"))

((identifier) @type.builtin
  (#any-of? @type.builtin
    "half" "half2" "half3" "half4" "half2x2" "half3x3" "half4x4"
    "float" "float2" "float3" "float4" "float2x2" "float3x3" "float4x4"
    "min16float" "min16float2" "min16float3" "min16float4"
    "double" "double2" "double3" "double4"
    "int2" "int3" "int4"
    "uint" "uint2" "uint3" "uint4"
    "bool2" "bool3" "bool4"
    "Texture1D" "Texture2D" "Texture3D" "TextureCube" "Texture2DArray" "TextureCubeArray" "Texture2DMS"
    "RWTexture1D" "RWTexture2D" "RWTexture3D" "RWTexture2DArray"
    "SamplerState" "SamplerComparisonState"
    "Buffer" "RWBuffer" "StructuredBuffer" "RWStructuredBuffer"
    "ByteAddressBuffer" "RWByteAddressBuffer" "ConstantBuffer"
    "AppendStructuredBuffer" "ConsumeStructuredBuffer"))

((type_identifier) @type.builtin
  (#any-of? @type.builtin
    "half" "half2" "half3" "half4" "half2x2" "half3x3" "half4x4"
    "float" "float2" "float3" "float4" "float2x2" "float3x3" "float4x4"
    "min16float" "min16float2" "min16float3" "min16float4"
    "double" "double2" "double3" "double4"
    "int2" "int3" "int4"
    "uint" "uint2" "uint3" "uint4"
    "bool2" "bool3" "bool4"
    "Texture1D" "Texture2D" "Texture3D" "TextureCube" "Texture2DArray" "TextureCubeArray" "Texture2DMS"
    "RWTexture1D" "RWTexture2D" "RWTexture3D" "RWTexture2DArray"
    "SamplerState" "SamplerComparisonState"
    "Buffer" "RWBuffer" "StructuredBuffer" "RWStructuredBuffer"
    "ByteAddressBuffer" "RWByteAddressBuffer" "ConstantBuffer"
    "AppendStructuredBuffer" "ConsumeStructuredBuffer"))

(call_expression
  function: (identifier) @function)

(call_expression
  function: (field_expression
    field: (field_identifier) @function.method))

(function_declarator
  declarator: (identifier) @function)

(preproc_def
  name: (identifier) @constant)

(preproc_function_def
  name: (identifier) @function.macro)

[
  "("
  ")"
  "{"
  "}"
  "["
  "]"
] @punctuation.bracket

[
  ","
  ";"
  ":"
  "."
] @punctuation.delimiter
