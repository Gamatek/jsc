export {
    tryAnalyzeBuiltinNew,
    tryAnalyzeStaticBuiltinCall,
    tryAnalyzeGlobalBuiltinCall,
} from "./builtins/static-calls.js";
export {
    tryAnalyzeMemberMethodCall,
    tryAnalyzeBuiltinMember,
} from "./builtins/member-calls.js";
