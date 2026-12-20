(comment) @comment

(string_literal) @string
(number_literal) @number
(true) @boolean
(false) @boolean

(primitive_type) @type.builtin
(type_identifier) @type
(field_identifier) @property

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
] @keyword

((identifier) @keyword
  (#any-of? @keyword
    "discard"
    "cbuffer"
    "tbuffer"
    "uniform"
    "in"
    "out"
    "inout"
    "groupshared"
    "register"
    "packoffset"))

((identifier) @type.builtin
  (#any-of? @type.builtin
    "half"
    "half2"
    "half3"
    "half4"
    "half3x3"
    "half4x4"
    "float"
    "float2"
    "float3"
    "float4"
    "float2x2"
    "float3x3"
    "float4x4"
    "int2"
    "int3"
    "int4"
    "uint"
    "uint2"
    "uint3"
    "uint4"
    "bool2"
    "bool3"
    "bool4"
    "Texture2D"
    "Texture3D"
    "TextureCube"
    "Texture2DArray"
    "RWTexture2D"
    "SamplerState"
    "SamplerComparisonState"
    "StructuredBuffer"
    "RWStructuredBuffer"
    "ByteAddressBuffer"
    "RWByteAddressBuffer"))

((type_identifier) @type.builtin
  (#any-of? @type.builtin
    "half"
    "half2"
    "half3"
    "half4"
    "float2"
    "float3"
    "float4"
    "float3x3"
    "float4x4"
    "int2"
    "int3"
    "int4"
    "uint"
    "uint2"
    "uint3"
    "uint4"
    "Texture2D"
    "Texture3D"
    "TextureCube"
    "Texture2DArray"
    "RWTexture2D"
    "SamplerState"
    "SamplerComparisonState"
    "StructuredBuffer"
    "RWStructuredBuffer"))

(call_expression
  function: (identifier) @function)

(call_expression
  function: (field_expression
    field: (field_identifier) @function.method))

(function_declarator
  declarator: (identifier) @function)

(preproc_def
  name: (identifier) @constant)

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
